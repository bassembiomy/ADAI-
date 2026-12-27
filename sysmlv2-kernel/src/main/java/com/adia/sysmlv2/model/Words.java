package com.adia.sysmlv2.model;

import java.util.Locale;

/** Words for messages, and how much two words differ. */
public final class Words {
	private Words() {
	}

	/** 'PartDefinition' as 'part definition'. */
	public static String kind(String metaclass) {
		return metaclass.replaceAll("(?<=[a-z])(?=[A-Z])", " ").toLowerCase(Locale.ROOT);
	}

	/** The kind with its article: 'a part definition', 'an item definition'. */
	public static String aKind(String metaclass) {
		String words = kind(metaclass);
		return ("aeio".indexOf(words.charAt(0)) >= 0 ? "an " : "a ") + words;
	}

	/** Edit distance with swapped neighbours counted once. */
	public static int distance(String a, String b) {
		int[] before = new int[b.length() + 1];
		int[] last = new int[b.length() + 1];
		int[] next = new int[b.length() + 1];
		for (int j = 0; j <= b.length(); j++) last[j] = j;
		for (int i = 1; i <= a.length(); i++) {
			next[0] = i;
			for (int j = 1; j <= b.length(); j++) {
				int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
				next[j] = Math.min(Math.min(next[j - 1] + 1, last[j] + 1), last[j - 1] + cost);
				if (i > 1 && j > 1 && a.charAt(i - 1) == b.charAt(j - 2) && a.charAt(i - 2) == b.charAt(j - 1)) {
					next[j] = Math.min(next[j], before[j - 2] + 1);
				}
			}
			int[] free = before;
			before = last;
			last = next;
			next = free;
		}
		return last[b.length()];
	}
}
