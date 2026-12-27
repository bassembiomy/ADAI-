package com.adia.sysmlv2.eval;

/**
 * What a verdict rests on. This is the one place a TRUE comes into being: the statement must have
 * been evaluated to true, from values that are all set, with nothing speaking against its evidence.
 *
 * @param holds    the value of the statement, or null if it could not be computed (an unset operand
 *                 that matters, an unsupported construct, missing tool data)
 * @param obstacle why even a computed "true" cannot be relied on, or null
 */
record Evidence(Boolean holds, String obstacle) {
	Verdict verdict() {
		if (Boolean.FALSE.equals(holds)) return Verdict.FALSE;
		return Boolean.TRUE.equals(holds) && obstacle == null ? Verdict.TRUE : Verdict.UNDETERMINED;
	}
}
