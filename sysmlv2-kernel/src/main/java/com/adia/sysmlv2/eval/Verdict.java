package com.adia.sysmlv2.eval;

import java.util.Collection;
import java.util.Locale;

/** Three-valued result: missing data is never TRUE. */
public enum Verdict {
	TRUE, FALSE, UNDETERMINED;

	public String text() {
		return name().toLowerCase(Locale.ROOT);
	}

	/** Conjunction: any false wins, then any unknown; an empty collection decides nothing. */
	public static Verdict all(Collection<Verdict> parts) {
		if (parts.contains(FALSE)) return FALSE;
		// The only other source of TRUE is Evidence; this is the conjunction of such results.
		return parts.isEmpty() || parts.contains(UNDETERMINED) ? UNDETERMINED : TRUE;
	}
}
