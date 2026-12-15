import * as fs from 'node:fs';
import * as path from 'node:path';
import { TargetRegistry } from '../../engine/targetPacks/TargetRegistry';
import { getDefaultTargetRegistry } from '../../engine/targetPacks/defaultTargetPacks';
import type { TargetPackManifest, TargetVerificationRecipe } from '../../engine/targetPacks/targetPackTypes';
import {
  type ActivityEvidence,
  type CommandEvidence,
  computeFileSha256,
} from './smVerificationEvidence';
import type { SMCStandard } from './smModel';
import { runTool } from './smToolRunner';

export interface TargetCompileDetails {
  targetId: string | null;
  packVersion: string | null;
  packHash: string | null;
  compiler: string | null;
  compilerVersion: string | null;
  outputFile: string | null;
  outputHash: string | null;
  diagnostics: readonly string[];
}

export interface TargetCompileRequest {
  targetId: string | null;
  packVersion?: string;
  sourceDir: string;
  productionFiles?: readonly string[];
  registry?: TargetRegistry;
  timeoutMs?: number;
  overrideRecipe?: Partial<TargetVerificationRecipe>;
  /** C standard of the package (default c11); becomes `-std=<cStandard>` in the built-in recipe. */
  cStandard?: SMCStandard;
}

export interface SMTargetCompileAdapter {
  compile(request: TargetCompileRequest): Promise<ActivityEvidence<TargetCompileDetails>>;
}

export async function compileTargetPackage(
  request: TargetCompileRequest,
): Promise<ActivityEvidence<TargetCompileDetails>> {
  if (!request.targetId) {
    return {
      activity: 'target-compilation',
      status: 'NOT_RUN',
      summary: 'No target configured for state machine package.',
      command: null,
      details: {
        targetId: null,
        packVersion: null,
        packHash: null,
        compiler: null,
        compilerVersion: null,
        outputFile: null,
        outputHash: null,
        diagnostics: [],
      },
    };
  }

  const registry = request.registry ?? getDefaultTargetRegistry();
  const manifest = registry.getTarget(request.targetId, request.packVersion);

  if (!manifest) {
    return {
      activity: 'target-compilation',
      status: 'FAIL',
      summary: `Configured target pack '${request.targetId}' not found in registry.`,
      command: null,
      details: {
        targetId: request.targetId,
        packVersion: null,
        packHash: null,
        compiler: null,
        compilerVersion: null,
        outputFile: null,
        outputHash: null,
        diagnostics: [`Target pack '${request.targetId}' is not registered`],
      },
    };
  }

  const usesExplicitRecipe = Boolean(manifest.verificationRecipe?.args || request.overrideRecipe?.args);
  const pinned = manifest.pinnedToolchains[0];
  const recipe: TargetVerificationRecipe = {
    ...(manifest.verificationRecipe ?? {
      executable: pinned?.name ?? 'gcc',
      args: [],
      sourceGlobs: ['*.c'],
      includeDirectories: ['.'],
      outputPath: 'firmware.elf',
      versionArgs: ['--version'],
    }),
    ...(request.overrideRecipe ?? {}),
  };

  // Resolve sources
  let sourceFiles: string[] = [];
  if (request.productionFiles && request.productionFiles.length > 0) {
    sourceFiles = [...request.productionFiles];
  } else if (fs.existsSync(request.sourceDir)) {
    const entries = fs.readdirSync(request.sourceDir);
    sourceFiles = entries.filter((file) => file.endsWith('.c'));
  }

  if (!usesExplicitRecipe) {
    return compileWithBuiltInRecipe(request, manifest, recipe, sourceFiles);
  }

  const expandedArgs: string[] = [];
  for (const arg of recipe.args) {
    if (arg === '{sources}') {
      expandedArgs.push(...sourceFiles);
    } else if (arg.includes('{sources}')) {
      for (const src of sourceFiles) {
        expandedArgs.push(arg.replaceAll('{sources}', src));
      }
    } else if (arg.includes('{outputFile}')) {
      expandedArgs.push(arg.replaceAll('{outputFile}', recipe.outputPath));
    } else {
      expandedArgs.push(arg);
    }
  }

  const result = await runTool({
    executable: recipe.executable,
    args: expandedArgs,
    cwd: request.sourceDir,
    timeoutMs: request.timeoutMs ?? 60_000,
    versionArgs: recipe.versionArgs ?? ['--version'],
  });

  if (!result.available) {
    return {
      activity: 'target-compilation',
      status: 'NOT_RUN',
      summary: `Configured target compiler '${recipe.executable}' is not available on host: ${result.command.stderr || 'Command not found'}`,
      command: result.command,
      details: {
        targetId: request.targetId,
        packVersion: manifest.packVersion,
        packHash: manifest.contentHash,
        compiler: recipe.executable,
        compilerVersion: null,
        outputFile: null,
        outputHash: null,
        diagnostics: [result.command.stderr || 'Command not found'],
      },
    };
  }

  const diagnostics: string[] = [];
  if (result.command.stderr.trim().length > 0) {
    diagnostics.push(...result.command.stderr.trim().split(/\r?\n/));
  }
  if (result.command.exitCode !== 0 && diagnostics.length === 0 && result.command.stdout.trim().length > 0) {
    diagnostics.push(...result.command.stdout.trim().split(/\r?\n/));
  }

  if (result.command.exitCode !== 0) {
    return {
      activity: 'target-compilation',
      status: 'FAIL',
      summary: `Target compilation failed with exit code ${result.command.exitCode}`,
      command: result.command,
      details: {
        targetId: request.targetId,
        packVersion: manifest.packVersion,
        packHash: manifest.contentHash,
        compiler: recipe.executable,
        compilerVersion: result.command.toolVersion,
        outputFile: null,
        outputHash: null,
        diagnostics,
      },
    };
  }

  const outputPath = path.resolve(request.sourceDir, recipe.outputPath);
  if (!fs.existsSync(outputPath)) {
    return {
      activity: 'target-compilation',
      status: 'FAIL',
      summary: `Target compilation succeeded but expected output artifact '${recipe.outputPath}' was not produced.`,
      command: result.command,
      details: {
        targetId: request.targetId,
        packVersion: manifest.packVersion,
        packHash: manifest.contentHash,
        compiler: recipe.executable,
        compilerVersion: result.command.toolVersion,
        outputFile: recipe.outputPath,
        outputHash: null,
        diagnostics: [`Expected artifact '${recipe.outputPath}' not found`],
      },
    };
  }

  const outputHash = computeFileSha256(outputPath);

  return {
    activity: 'target-compilation',
    status: 'PASS',
    summary: `Target compilation succeeded for ${request.targetId} (${manifest.packVersion}), producing ${recipe.outputPath}.`,
    command: result.command,
    details: {
      targetId: request.targetId,
      packVersion: manifest.packVersion,
      packHash: manifest.contentHash,
      compiler: recipe.executable,
      compilerVersion: result.command.toolVersion,
      outputFile: recipe.outputPath,
      outputHash,
      diagnostics: [],
    },
  };
}

export const createTargetCompileAdapter = (
  registry?: TargetRegistry,
): SMTargetCompileAdapter => ({
  compile: (request) => compileTargetPackage({ ...request, registry: request.registry ?? registry }),
});

const unavailableEvidence = (
  request: TargetCompileRequest,
  manifest: TargetPackManifest,
  recipe: TargetVerificationRecipe,
  command: CommandEvidence,
): ActivityEvidence<TargetCompileDetails> => ({
  activity: 'target-compilation',
  status: 'NOT_RUN',
  summary: `Configured target compiler '${recipe.executable}' is not available on host: ${command.stderr || 'Command not found'}`,
  command,
  details: {
    targetId: request.targetId,
    packVersion: manifest.packVersion,
    packHash: manifest.contentHash,
    compiler: recipe.executable,
    compilerVersion: null,
    outputFile: null,
    outputHash: null,
    diagnostics: [command.stderr || 'Command not found'],
  },
});

const versionMatchesPin = (reported: string | null, pin: string): boolean =>
  reported !== null && new RegExp(`(^|[^0-9.])${pin.replace(/\./g, '\\.')}($|[^0-9.])`).test(reported);

/**
 * Built-in target recipe: pack `compilerFlags` (-mmcu, -DF_CPU ...), `-std=<cStandard>` and the strict flags
 * `-Wall -Wextra -Werror -pedantic-errors`; every source is compiled with `-c`, the objects are then linked
 * (relocatable `-r` link: the generated package is a library without `main`/startup code) into the output
 * artifact, whose SHA-256 is recorded. The compiler's `--version` must contain the pack's pinned version.
 */
async function compileWithBuiltInRecipe(
  request: TargetCompileRequest,
  manifest: TargetPackManifest,
  recipe: TargetVerificationRecipe,
  sourceFiles: readonly string[],
): Promise<ActivityEvidence<TargetCompileDetails>> {
  const pin = manifest.pinnedToolchains.find((tc) => tc.name === recipe.executable);
  const std = request.cStandard ?? 'c11';
  const timeoutMs = request.timeoutMs ?? 60_000;
  const flags = [
    ...manifest.buildRecipes.compilerFlags,
    `-std=${std}`,
    '-Wall',
    '-Wextra',
    '-Werror',
    '-pedantic-errors',
    ...recipe.includeDirectories.map((dir) => `-I${dir}`),
  ];
  const base = {
    targetId: request.targetId,
    packVersion: manifest.packVersion,
    packHash: manifest.contentHash,
    compiler: recipe.executable,
  };
  const fail = (
    summary: string,
    command: CommandEvidence | null,
    compilerVersion: string | null,
    diagnostics: string[],
  ): ActivityEvidence<TargetCompileDetails> => ({
    activity: 'target-compilation',
    status: 'FAIL',
    summary,
    command,
    details: { ...base, compilerVersion, outputFile: null, outputHash: null, diagnostics },
  });

  // Toolchain identity first: absent -> NOT_RUN, different version -> FAIL (wrong toolchain).
  const probe = await runTool({
    executable: recipe.executable,
    args: recipe.versionArgs ?? ['--version'],
    cwd: request.sourceDir,
    timeoutMs: 10_000,
  });
  if (!probe.available) {
    return unavailableEvidence(request, manifest, recipe, probe.command);
  }
  const reportedVersion = probe.command.stdout.trim().split(/\r?\n/)[0] ?? null;
  if (pin && !versionMatchesPin(reportedVersion, pin.version)) {
    return fail(
      `Target toolchain '${recipe.executable}' reports '${reportedVersion ?? 'no version'}' but the pack pins ${pin.version}: wrong toolchain.`,
      probe.command,
      reportedVersion,
      [`Pinned ${pin.name} ${pin.version}, found '${reportedVersion ?? 'unknown'}'`],
    );
  }

  const objects: string[] = [];
  let lastCommand: CommandEvidence = probe.command;
  for (const source of sourceFiles) {
    const object = `${source.replace(/\.c$/, '')}.o`;
    const compiled = await runTool({
      executable: recipe.executable,
      args: [...flags, '-c', source, '-o', object],
      cwd: request.sourceDir,
      timeoutMs,
    });
    lastCommand = { ...compiled.command, toolVersion: reportedVersion };
    if (!compiled.available || compiled.command.exitCode !== 0) {
      const text = (compiled.command.stderr || compiled.command.stdout).trim();
      return fail(
        `Target compilation of ${source} failed with exit code ${compiled.command.exitCode}`,
        lastCommand,
        reportedVersion,
        text ? text.split(/\r?\n/) : [],
      );
    }
    objects.push(object);
  }
  if (objects.length === 0) {
    return fail('Target compilation found no C sources to compile.', null, reportedVersion, ['No .c sources in package']);
  }

  // A relocatable (-r) link places no sections, so the pack's final-link linker script (-T...) does not apply
  // (and the script is not part of the generated package); all other linker flags are kept.
  const relocatableLinkerFlags = manifest.buildRecipes.linkerFlags.filter((flag) => !/^-T/.test(flag));
  const linked = await runTool({
    executable: recipe.executable,
    args: [...flags, '-r', ...objects, ...relocatableLinkerFlags, '-o', recipe.outputPath],
    cwd: request.sourceDir,
    timeoutMs,
  });
  lastCommand = { ...linked.command, toolVersion: reportedVersion };
  if (!linked.available || linked.command.exitCode !== 0) {
    const text = (linked.command.stderr || linked.command.stdout).trim();
    return fail(
      `Target link failed with exit code ${linked.command.exitCode}`,
      lastCommand,
      reportedVersion,
      text ? text.split(/\r?\n/) : [],
    );
  }

  const outputPath = path.resolve(request.sourceDir, recipe.outputPath);
  if (!fs.existsSync(outputPath)) {
    return fail(
      `Target link succeeded but expected output artifact '${recipe.outputPath}' was not produced.`,
      lastCommand,
      reportedVersion,
      [`Expected artifact '${recipe.outputPath}' not found`],
    );
  }

  return {
    activity: 'target-compilation',
    status: 'PASS',
    summary: `Target compilation succeeded for ${request.targetId} (${manifest.packVersion}) with ${recipe.executable} ${pin?.version ?? ''}, producing ${recipe.outputPath}.`,
    command: lastCommand,
    details: {
      ...base,
      compilerVersion: reportedVersion,
      outputFile: recipe.outputPath,
      outputHash: computeFileSha256(outputPath),
      diagnostics: [],
    },
  };
}
