package com.adia.sysmlv2;

/** The time budget of the request served by the current thread; long computations poll it. */
public final class Deadline {
	/** Thrown when the budget is used up. Deliberately not a kind of "undetermined": nothing may absorb it. */
	public static final class Expired extends RuntimeException {
		private static final long serialVersionUID = 1L;

		Expired() {
			super("The request took too long and was cancelled", null, false, false);
		}
	}

	private static final ThreadLocal<long[]> END = new ThreadLocal<>();

	private Deadline() {
	}

	public static void start(long millis) {
		END.set(new long[] { System.nanoTime() + millis * 1_000_000 });
	}

	public static void clear() {
		END.remove();
	}

	public static void check() {
		long[] end = END.get();
		if (end != null && System.nanoTime() - end[0] > 0) throw new Expired();
	}
}
