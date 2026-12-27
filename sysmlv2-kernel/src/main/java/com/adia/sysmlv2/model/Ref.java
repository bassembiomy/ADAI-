package com.adia.sysmlv2.model;

import java.util.ArrayList;
import java.util.List;

/**
 * A written reference: a qualified name or feature chain. Every segment keeps its source range
 * and resolved target so a rename can rewrite exactly the text that denotes an element.
 */
public final class Ref {
	public static final class Segment {
		public final String name;
		public final int start;
		public final int end;
		/** True when the segment follows '.', i.e. starts a new step of a feature chain. */
		public final boolean chained;
		public Element target;

		public Segment(String name, int start, int end, boolean chained) {
			this.name = name;
			this.start = start;
			this.end = end;
			this.chained = chained;
		}
	}

	public final List<Segment> segments = new ArrayList<>(2);
	public boolean global;
	public boolean conjugated;
	public String text = "";
	public Element target;
	/** Set once resolution has been attempted, so library references are never written again. */
	public boolean resolved;

	public int start() {
		return segments.get(0).start;
	}

	public int end() {
		return segments.get(segments.size() - 1).end;
	}

	public String simpleName() {
		return segments.get(segments.size() - 1).name;
	}
}
