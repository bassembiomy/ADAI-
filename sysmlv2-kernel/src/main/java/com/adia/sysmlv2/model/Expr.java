package com.adia.sysmlv2.model;

import java.util.ArrayList;
import java.util.List;

/** Expression syntax tree. The meaning of {@code args} depends on {@link #kind}. */
public final class Expr {
	public enum Kind {
		/** value holds Boolean, Long, Double or String; op "*" marks the unbounded literal. */
		LITERAL,
		NULL,
		/** ref: the referenced name or feature chain. */
		NAME,
		/** args[0] . ref */
		CHAIN,
		/** op args[0] */
		UNARY,
		/** args[0] op args[1] */
		BINARY,
		/** if args[0] ? args[1] else args[2] */
		CONDITIONAL,
		/** op in hastype/istype/@/@@/as/meta applied to optional args[0] with type ref. */
		CLASSIFY,
		/** all ref */
		EXTENT,
		/** ref(args); argRefs names named arguments. */
		INVOKE,
		/** args[0] -> ref(args[1..]) */
		ARROW,
		/** new ref(args) */
		NEW,
		/** (args...) */
		SEQUENCE,
		/** args[0] #(args[1]) */
		INDEX,
		/** args[0] [args[1]]: a quantity with a unit. */
		QUANTITY,
		/** args[0] .? args[1] */
		SELECT,
		/** args[0] . args[1] where args[1] is a body */
		COLLECT,
		/** body: parameters as owned elements plus its result expression. */
		BODY,
		/** ref.metadata */
		METADATA_ACCESS,
		/** Never written: stands for the value a design tool gives an attribute; value says which. */
		MEASURED
	}

	public final Kind kind;
	public String op;
	public Object value;
	public Ref ref;
	public Element body;
	public final List<Expr> args = new ArrayList<>(2);
	/** Parallel to args for named arguments; entries are null for positional ones. */
	public List<Ref> argRefs;
	public int start;
	public int end;

	public Expr(Kind kind, int start) {
		this.kind = kind;
		this.start = start;
	}
}
