package com.adia.sysmlv2.eval;

import java.util.List;

/** Verdict of one element with the constraints it was decided from. */
public record Evaluation(Verdict verdict, List<Constraint> constraints, String message) {
	public record Constraint(String id, String text, String role, Verdict result, List<Operand> operands,
			String message) {
	}

	public record Operand(String name, Object value, String unit) {
	}
}
