package com.adia.sysmlv2.model;

import java.util.Arrays;

/** A source file and its line table. */
public final class SourceFile {
	public final String path;
	public final String text;
	private int[] lineStarts;

	public SourceFile(String path, String text) {
		this.path = path;
		this.text = text;
	}

	/** Folder of the used libraries in a project; its files are read-only (docs/sysmlv2/LIBRARIES.md). */
	public static final String LIBRARIES = "@libraries/";

	public boolean isUsedLibrary() {
		return path.startsWith(LIBRARIES);
	}

	public boolean isKerml() {
		return path.endsWith(".kerml");
	}

	/** One-based line and column of an offset. */
	public int[] position(int offset) {
		int[] starts = lineStarts();
		int found = Arrays.binarySearch(starts, offset);
		int line = found >= 0 ? found : -found - 2;
		return new int[] { line + 1, offset - starts[line] + 1 };
	}

	private int[] lineStarts() {
		if (lineStarts == null) {
			int[] starts = new int[16];
			int count = 1;
			for (int i = 0; i < text.length(); i++) {
				if (text.charAt(i) != '\n') continue;
				if (count == starts.length) starts = Arrays.copyOf(starts, count * 2);
				starts[count++] = i + 1;
			}
			lineStarts = Arrays.copyOf(starts, count);
		}
		return lineStarts;
	}
}
