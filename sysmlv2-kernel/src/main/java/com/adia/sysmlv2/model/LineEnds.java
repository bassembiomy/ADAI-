package com.adia.sysmlv2.model;

/** Keeps inserted text in the line-end style of the file it goes into. */
public final class LineEnds {
	private LineEnds() {
	}

	public static String like(String file, String inserted) {
		if (!file.contains("\r\n")) return inserted;
		return inserted.replace("\r\n", "\n").replace("\n", "\r\n");
	}
}
