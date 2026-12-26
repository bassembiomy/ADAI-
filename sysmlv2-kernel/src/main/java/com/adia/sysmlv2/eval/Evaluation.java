package com.adia.sysmlv2.eval;

import java.util.List;

/** Verdict of one element with the constraints it was decided from. */
public record Evaluation(Verdict verdict, List<Constraint> constraints, String message, Result result) {
	/** The value of an analysis case, or why it could not be computed. */
	public record Result(Object value, String unit, String message) {
	}

	public Evaluation(Verdict verdict, List<Constraint> constraints, String message) {
		this(verdict, constraints, message, null);
	}

	public record Constraint(String id, String text, String role, Verdict result, List<Operand> operands,
			String message) {
	}

	public record Operand(String name, Object value, String unit) {
	}
}
