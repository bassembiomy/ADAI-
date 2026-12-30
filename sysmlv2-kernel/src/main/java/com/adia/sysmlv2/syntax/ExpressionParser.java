package com.adia.sysmlv2.syntax;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;

/** The KerML expression language, shared by KerML and SysML. */
abstract class ExpressionParser extends ParserBase {
	private static final int MAX_OPERATORS = 2000;

	/** Binary operators from loosest to tightest binding, up to the classification level. */
	private static final String[][] LOGIC_LEVELS = {
		{ "??" }, { "implies" }, { "|", "or" }, { "xor" }, { "&", "and" }, { "==", "!=", "===", "!==" } };
	private static final String[][] ARITHMETIC_LEVELS = {
		{ "<", ">", "<=", ">=" }, { ".." }, { "+", "-" }, { "*", "/", "%" } };

	ExpressionParser(SourceFile file, Set<String> reserved, List<Diagnostic> diagnostics) {
		super(file, reserved, diagnostics);
	}

	/** Parses a '{ ... }' expression body whose members belong to {@code body}. */
	protected abstract void expressionBody(Element body);

	protected Expr expression() {
		enter();
		Expr result;
		if (at("if")) {
			result = new Expr(Expr.Kind.CONDITIONAL, peek().start());
			next();
			result.args.add(expression());
			expect("?");
			result.args.add(expression());
			expect("else");
			result.args.add(expression());
			result.end = lastEnd();
		} else {
			result = logical(0);
		}
		leave();
		return result;
	}

	private Expr logical(int level) {
		if (level == LOGIC_LEVELS.length) return classification();
		Expr left = logical(level + 1);
		int count = 0;
		while (atAny(LOGIC_LEVELS[level])) {
			checkLength(++count);
			String op = next().text();
			left = binary(op, left, logical(level + 1));
		}
		return left;
	}

	private void checkLength(int count) {
		if (count > MAX_OPERATORS) throw new SyntaxError(peek(), "expression is too long");
	}

	private Expr classification() {
		if (atAny("hastype", "istype", "@", "@@", "as", "meta")) {
			int start = peek().start();
			return classify(next().text(), null, start);
		}
		Expr left = arithmetic(0);
		int count = 0;
		while (atAny("hastype", "istype", "@", "@@", "as", "meta")) {
			checkLength(++count);
			left = classify(next().text(), left, left.start);
		}
		return left;
	}

	private Expr classify(String op, Expr operand, int start) {
		Expr e = new Expr(Expr.Kind.CLASSIFY, start);
		e.op = op;
		if (operand != null) e.args.add(operand);
		e.ref = qualifiedName();
		e.end = lastEnd();
		return e;
	}

	private Expr arithmetic(int level) {
		if (level == ARITHMETIC_LEVELS.length) return exponent();
		Expr left = arithmetic(level + 1);
		int count = 0;
		while (atAny(ARITHMETIC_LEVELS[level])) {
			checkLength(++count);
			String op = next().text();
			left = binary(op, left, arithmetic(level + 1));
		}
		return left;
	}

	private Expr exponent() {
		Expr left = unary();
		if (!atAny("**", "^")) return left;
		enter();
		String op = next().text();
		Expr result = binary(op, left, exponent());
		leave();
		return result;
	}

	private Expr unary() {
		if (atAny("+", "-", "~", "not")) {
			Expr e = new Expr(Expr.Kind.UNARY, peek().start());
			e.op = next().text();
			enter();
			e.args.add(unary());
			leave();
			e.end = lastEnd();
			return e;
		}
		if (at("all")) {
			Expr e = new Expr(Expr.Kind.EXTENT, next().start());
			e.ref = qualifiedName();
			e.end = lastEnd();
			return e;
		}
		return postfix(primary());
	}

	private Expr binary(String op, Expr left, Expr right) {
		Expr e = new Expr(Expr.Kind.BINARY, left.start);
		e.op = op;
		e.args.add(left);
		e.args.add(right);
		e.end = right.end;
		return e;
	}

	private Expr wrap(Expr.Kind kind, Expr base) {
		Expr e = new Expr(kind, base.start);
		e.args.add(base);
		return e;
	}

	private Expr postfix(Expr e) {
		int count = 0;
		while (true) {
			checkLength(++count);
			if (at("[")) {
				next();
				Expr q = wrap(Expr.Kind.QUANTITY, e);
				q.args.add(sequence("]"));
				expect("]");
				e = q;
			} else if (at("#") && peek(1).is("(")) {
				next();
				next();
				Expr index = wrap(Expr.Kind.INDEX, e);
				index.args.add(sequence(")"));
				expect(")");
				e = index;
			} else if (at(".?")) {
				next();
				Expr select = wrap(Expr.Kind.SELECT, e);
				select.args.add(bodyExpression());
				e = select;
			} else if (at(".") && peek(1).is("{")) {
				next();
				Expr collect = wrap(Expr.Kind.COLLECT, e);
				collect.args.add(bodyExpression());
				e = collect;
			} else if (at(".") && peek(1).is("metadata") && e.kind == Expr.Kind.NAME) {
				next();
				next();
				Expr access = new Expr(Expr.Kind.METADATA_ACCESS, e.start);
				access.ref = e.ref;
				e = access;
			} else if (at(".")) {
				next();
				Expr chain = wrap(Expr.Kind.CHAIN, e);
				chain.ref = featureReference();
				e = chain;
			} else if (at("->")) {
				next();
				e = arrow(e);
			} else if (at("(") && (e.kind == Expr.Kind.NAME || e.kind == Expr.Kind.CHAIN)) {
				Expr call;
				if (e.kind == Expr.Kind.NAME) {
					call = new Expr(Expr.Kind.INVOKE, e.start);
				} else {
					call = wrap(Expr.Kind.ARROW, e.args.get(0));
					call.op = ".";
				}
				call.ref = e.ref;
				arguments(call);
				e = call;
			} else {
				return e;
			}
			e.end = lastEnd();
		}
	}

	private Expr arrow(Expr source) {
		Expr call = wrap(Expr.Kind.ARROW, source);
		call.ref = qualifiedName();
		if (at("{")) {
			call.args.add(bodyExpression());
		} else if (at("(")) {
			arguments(call);
		} else {
			// A function passed by name, as in xs->reduce '+'
			Expr function = new Expr(Expr.Kind.NAME, peek().start());
			function.ref = qualifiedName();
			function.end = lastEnd();
			call.args.add(function);
		}
		return call;
	}

	private void arguments(Expr call) {
		expect("(");
		if (accept(")")) return;
		boolean named = atName() && peek(1).is("=");
		if (named) call.argRefs = new ArrayList<>();
		if (named) {
			for (int i = 0; i < call.args.size(); i++) call.argRefs.add(null);
		}
		do {
			if (named) {
				call.argRefs.add(qualifiedName());
				expect("=");
			}
			call.args.add(expression());
		} while (accept(","));
		expect(")");
	}

	/** Comma separated expressions; a single one is returned unwrapped. */
	private Expr sequence(String close) {
		Expr first = expression();
		if (!at(",")) return first;
		Expr list = wrap(Expr.Kind.SEQUENCE, first);
		int count = 0;
		while (accept(",")) {
			checkLength(++count);
			if (at(close)) break;
			list.args.add(expression());
		}
		list.end = lastEnd();
		return list;
	}

	private Expr primary() {
		Token t = peek();
		return switch (t.kind()) {
			case INTEGER -> literal(integer(next()), t);
			case REAL -> literal(Double.valueOf(next().text()), t);
			case STRING -> literal(Lexer.unquote(next().text()), t);
			default -> nonLiteral(t);
		};
	}

	private static Object integer(Token t) {
		try {
			return Long.valueOf(t.text());
		} catch (NumberFormatException e) {
			return Double.valueOf(t.text());
		}
	}

	/** A literal that started at {@code first} and ends at the last consumed token. */
	private Expr literal(Object value, Token first) {
		Expr e = new Expr(Expr.Kind.LITERAL, first.start());
		e.value = value;
		e.end = lastEnd();
		return e;
	}

	private Expr nonLiteral(Token t) {
		if (t.is("true") || t.is("false")) {
			next();
			return literal(t.is("true"), t);
		}
		if (t.is("null")) {
			next();
			Expr none = new Expr(Expr.Kind.NULL, t.start());
			none.end = lastEnd();
			return none;
		}
		if (t.is("*")) {
			next();
			Expr unbounded = literal(null, t);
			unbounded.op = "*";
			return unbounded;
		}
		if (t.is("(")) {
			next();
			if (accept(")")) {
				Expr empty = new Expr(Expr.Kind.NULL, t.start());
				empty.end = lastEnd();
				return empty;
			}
			Expr inner = sequence(")");
			expect(")");
			// The brackets belong to the text of the expression, so that replacing it takes them along.
			inner.start = t.start();
			inner.end = lastEnd();
			return inner;
		}
		if (t.is("{")) return bodyExpression();
		if (t.is("new")) return constructor();
		if (atReference()) {
			Expr name = new Expr(Expr.Kind.NAME, t.start());
			name.ref = featureReference();
			name.end = lastEnd();
			return name;
		}
		throw error("expected an expression");
	}

	private Expr constructor() {
		Expr e = new Expr(Expr.Kind.NEW, next().start());
		e.ref = qualifiedName();
		arguments(e);
		e.end = lastEnd();
		return e;
	}

	private Expr bodyExpression() {
		if (!at("{")) throw error("expected '{'");
		Expr e = new Expr(Expr.Kind.BODY, peek().start());
		e.body = new Element("Expression");
		e.body.start = e.start;
		e.body.file = file;
		expressionBody(e.body);
		e.body.end = lastEnd();
		e.end = lastEnd();
		return e;
	}

	/** A reference used where only a name or chain is allowed. */
	protected Ref typeReference() {
		boolean conjugated = accept("~");
		Ref ref = featureReference();
		ref.conjugated = conjugated;
		return ref;
	}
}
