function filter_single()
% FILTER_SINGLE  Golden runner for D26 rule 2: does Simulink accumulate a filter in single?
%
%   WHY THIS EXISTS
%   ADIA's float32 compute rules (decision D26, rule 2) say that the filter and state-space blocks (LOW_PASS_FILTER,
%   HIGH_PASS_FILTER, MOVING_AVERAGE, STATE_SPACE, DISCRETE_TRANSFER_FUNCTION) keep a SINGLE accumulator when their signal
%   is single, because Simulink's internal data types of these blocks default to 'Inherit: Inherit via internal rule'.
%   That is an assumption until Simulink is run. If Simulink keeps a DOUBLE accumulator for a single filter, D26 must
%   change for filters (WP-M3, with acceptance first).
%   The output of the block is single either way, so the output class alone does not answer the question. The script
%   therefore computes two references from the recorded input and writes how far Simulink's output is from each:
%       ref_single : every operation in single (coefficients and accumulator), rounded after each operation
%       ref_double : the recurrence in double, rounded only at the output
%   (maxDiffVsDouble, maxDiffVsSingle in the .meta.json).
%
%   PARAMETERS CHOSEN TO DISCRIMINATE (checked before writing this file, see the test's always-run check)
%   The first version (0.1 / (z - 0.9), 2 s) differed between the two references by about 1e-7, so no golden could decide
%   anything. The filter here has a pole at 0.9999 (time constant 1e4 samples) and DC gain 1, and it runs 200 s on an input
%   of about 1000, so that rounding accumulates: the largest difference between the two references is about 1000 float32
%   ULPs of the output at the sine input and 4000 at the step (the test asserts at least 1000). Most of that difference is
%   the single-precision coefficient (0.9999 is not exact in float32); the accumulator rounding alone is about 280 ULP at the
%   sine input. A run of 10 s would reach only about 100 ULP, so the run is 200 s.
%
%   NOT VERIFIED (written without MATLAB; check on the first run, the .meta.json records what get_param reads back)
%   - Discrete Transfer Fcn parameters 'Numerator', 'Denominator', 'SampleTime', 'InitialStates'
%   - Step parameters 'Time', 'Before', 'After', 'SampleTime'; Sine Wave 'Amplitude', 'Bias', 'Frequency' (rad/s),
%     'SampleTime'
%   - 'simulink/Signal Attributes/Data Type Conversion' with 'OutDataTypeStr' = 'single' (the input conversion)
%   - the DTF data type parameters read back by readParam ('OutDataTypeStr', 'ParamDataTypeStr'): an unknown name is
%     recorded as 'n/a', not as an error, so a wrong name shows in the meta file instead of stopping the run
%   - whether the DTF coefficients are single too (the default data type of the parameters is what is run here)
%
%   WHAT IT RUNS
%   Two models, built in memory, each from one input (both single before the filter):
%       step : Step at t = 0 from 0 to 1000
%       sine : 1000 + sin(2*pi*0.5*t), Sine Wave with Bias 1000, amplitude 1, 0.5 Hz
%   Both are fed into a Discrete Transfer Fcn 0.0001 / (z - 0.9999): Numerator [0.0001], Denominator [1 -0.9999],
%   SampleTime 0.01, InitialStates 0. The numerator is one order below the denominator, so there is no direct feedthrough:
%       y(k) = 0.9999 y(k-1) + 0.0001 u(k-1),  y(0) = 0.
%   SOLVER: fixed-step discrete, FixedStep 0.01, StartTime 0, StopTime 200 (20001 samples).
%
%   HOW TO RUN
%       matlab -batch "run('scripts/xbridges-verification/goldens/filter_single.m')"
%
%   ENVIRONMENT (update the literals below if another release is used)
%       MATLAB R2024b (23.2.0), Simulink 24.2.
%
%   OUTPUT  docs/xbridges-verification/goldens/filter_single_<step|sine>.csv  (+ .meta.json)
%       Lines starting with '#' are the header (versions, settings, classes, the two reference differences). Then the column row:
%         t           sample time (s)
%         u           the input as Simulink delivered it (single, written as a double)
%         y           the DTF output (Simulink)
%         ref_double  the recurrence in double, computed here from u (not rounded)
%         ref_single  the recurrence with every operation in single, computed here from u
%       The closer reference (smaller maxDiffVsDouble or maxDiffVsSingle) is what Simulink did. Each file is about 2 MB.
%
%   SAFETY  Models are built in memory (new_system, never saved) and closed afterwards; no .slx is written.

  here = fileparts(mfilename('fullpath'));
  repoRoot = fileparts(fileparts(fileparts(here)));
  outDir = fullfile(repoRoot, 'docs', 'xbridges-verification', 'goldens');
  if ~exist(outDir, 'dir'); mkdir(outDir); end

  matlabVersion = 'R2024b (23.2.0)';      % <-- keep in sync with the header above
  simulinkVersion = '24.2';

  sampleTime = 0.01;
  stopTime = 200;
  numerator = '[0.0001]';
  denominator = '[1 -0.9999]';
  b = 0.0001;     % the same numbers as the Numerator / Denominator strings above
  a = 0.9999;

  inputKinds = {'step', 'sine'};
  for ii = 1:numel(inputKinds)
    inputKind = inputKinds{ii};
    [t, u, y, meta] = runOne(inputKind, sampleTime, stopTime, numerator, denominator, matlabVersion, simulinkVersion);

    % The two references, computed from the input Simulink actually delivered (the same sample grid as y).
    n = numel(t);
    refD = zeros(n, 1);
    refS = zeros(n, 1, 'single');
    for k = 2:n
      refD(k) = a * refD(k - 1) + b * double(u(k - 1));
      refS(k) = single(a) * refS(k - 1) + single(b) * u(k - 1);
    end
    meta.maxDiffVsDouble = sprintf('%.6g', max(abs(double(y) - refD)));
    meta.maxDiffVsSingle = sprintf('%.6g', max(abs(double(y) - double(refS))));
    meta.nSamples = sprintf('%d', n);

    base = sprintf('filter_single_%s', inputKind);
    fid = fopen(fullfile(outDir, [base '.csv']), 'w');
    if fid < 0; error('filter_single: cannot write %s', base); end
    fprintf(fid, '# filter_single golden for D26 rule 2 -- MATLAB %s, Simulink %s\n', matlabVersion, simulinkVersion);
    fprintf(fid, '# input=%s inputClass=%s outputClass=%s numerator=%s denominator=%s SampleTime=%.17g\n', ...
            inputKind, meta.inputClass, meta.outputClass, numerator, denominator, sampleTime);
    fprintf(fid, '# y(k) = 0.9999 y(k-1) + 0.0001 u(k-1), y(0) = 0; maxDiffVsDouble=%s maxDiffVsSingle=%s\n', ...
            meta.maxDiffVsDouble, meta.maxDiffVsSingle);
    fprintf(fid, 't,u,y,ref_double,ref_single\n');
    for k = 1:n
      fprintf(fid, '%.17g,%.17g,%.17g,%.17g,%.17g\n', t(k), double(u(k)), double(y(k)), refD(k), double(refS(k)));
    end
    fclose(fid);
    writeMeta(fullfile(outDir, [base '.meta.json']), meta);

    fprintf('%-6s samples %s, y class %s, max|y - ref_double| %s, max|y - ref_single| %s\n', ...
            inputKind, meta.nSamples, meta.outputClass, meta.maxDiffVsDouble, meta.maxDiffVsSingle);
  end
  fprintf('\nWritten to %s\n', outDir);
end

% ---------------------------------------------------------------------------------------------------------------------
function [t, u, y, meta] = runOne(inputKind, sampleTime, stopTime, numerator, denominator, matlabVersion, simulinkVersion)
  modelName = sprintf('xb_filter_single_%s', inputKind);
  if bdIsLoaded(modelName); close_system(modelName, 0); end
  new_system(modelName);
  load_system(modelName);
  guard = onCleanup(@() closeAndDelete(modelName)); %#ok<NASGU>

  if strcmp(inputKind, 'step')
    add_block('simulink/Sources/Step', [modelName '/src'], 'Time', '0', 'Before', '0', 'After', '1000', ...
              'SampleTime', num2str(sampleTime));
  else
    add_block('simulink/Sources/Sine Wave', [modelName '/src'], 'Amplitude', '1', 'Bias', '1000', ...
              'Frequency', '2*pi*0.5', 'SampleTime', num2str(sampleTime));
  end
  % The input is single before it reaches the filter: this is the case D26 rule 2 is about.
  add_block('simulink/Signal Attributes/Data Type Conversion', [modelName '/cast'], 'OutDataTypeStr', 'single');
  tfPath = [modelName '/tf'];
  add_block('simulink/Discrete/Discrete Transfer Fcn', tfPath, 'Numerator', numerator, 'Denominator', denominator, ...
            'SampleTime', num2str(sampleTime), 'InitialStates', '0');
  add_block('simulink/Sinks/To Workspace', [modelName '/u'], 'VariableName', 'golden_u', 'SaveFormat', 'Timeseries', ...
            'MaxDataPoints', 'inf', 'SampleTime', '-1');
  add_block('simulink/Sinks/To Workspace', [modelName '/y'], 'VariableName', 'golden_y', 'SaveFormat', 'Timeseries', ...
            'MaxDataPoints', 'inf', 'SampleTime', '-1');

  add_line(modelName, 'src/1', 'cast/1');
  add_line(modelName, 'cast/1', 'tf/1');
  add_line(modelName, 'cast/1', 'u/1');
  add_line(modelName, 'tf/1', 'y/1');

  set_param(modelName, 'SolverType', 'Fixed-step', 'Solver', 'FixedStepDiscrete', 'FixedStep', num2str(sampleTime), ...
            'StartTime', '0', 'StopTime', num2str(stopTime));
  set_param(modelName, 'ReturnWorkspaceOutputs', 'on');

  try
    simOut = sim(modelName);
  catch ME
    % A failed simulation is a set-up problem for this golden, not a result: stop, and say which model.
    error('filter_single: simulation of %s failed: %s', modelName, ME.message);
  end
  tsY = simOut.get('golden_y');
  tsU = simOut.get('golden_u');
  t = tsY.Time(:);
  y = tsY.Data(:);
  u = tsU.Data(:);
  if numel(tsU.Time) ~= numel(t)
    error('filter_single: input and output of %s have different sample counts', modelName);
  end

  % Read back what was actually in force, so the meta file cannot drift from the configuration that produced the CSV.
  meta = struct();
  meta.inputKind = inputKind;
  meta.matlabVersion = matlabVersion;
  meta.simulinkVersion = simulinkVersion;
  meta.solver = get_param(modelName, 'Solver');
  meta.solverType = get_param(modelName, 'SolverType');
  meta.fixedStep = get_param(modelName, 'FixedStep');
  meta.startTime = get_param(modelName, 'StartTime');
  meta.stopTime = get_param(modelName, 'StopTime');
  meta.numerator = get_param(tfPath, 'Numerator');
  meta.denominator = get_param(tfPath, 'Denominator');
  meta.dtfSampleTime = get_param(tfPath, 'SampleTime');
  meta.initialStates = get_param(tfPath, 'InitialStates');
  meta.dtfOutDataTypeStr = readParam(tfPath, 'OutDataTypeStr');
  meta.dtfParamDataTypeStr = readParam(tfPath, 'ParamDataTypeStr');
  meta.inputClass = class(u);
  meta.outputClass = class(y);
  meta.computer = computer();
end

function v = readParam(path, name)
  try
    v = get_param(path, name);
  catch
    v = 'n/a';
  end
end

function writeMeta(path, meta)
  fid = fopen(path, 'w');
  if fid < 0; error('filter_single: cannot write %s', path); end
  fprintf(fid, '{\n');
  keys = fieldnames(meta);
  for i = 1:numel(keys)
    v = strrep(char(meta.(keys{i})), '"', '\"');
    if i < numel(keys); sep = ','; else; sep = ''; end
    fprintf(fid, '  "%s": "%s"%s\n', keys{i}, v, sep);
  end
  fprintf(fid, '}\n');
  fclose(fid);
end

function closeAndDelete(modelName)
  try
    if bdIsLoaded(modelName); close_system(modelName, 0); end
  catch
  end
end
