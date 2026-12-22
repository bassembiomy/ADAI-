package com.adia.sysmlv2.syntax;

import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Supplier;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;

/** Constructs that KerML and SysML write the same way: namespaces, annotations and feature declarations. */
abstract class NamespaceParser extends ExpressionParser {
	NamespaceParser(SourceFile file, Set<String> reserved, List<Diagnostic> diagnostics) {
		super(file, reserved, diagnostics);
	}

	/** Parses one member of a body and adds it to {@code owner}. */
	protected abstract void member(Element owner);

	public Element parse() {
		Element root = new Element("Namespace");
		root.file = file;
		root.start = 0;
		root.end = file.text.length();
		members(root, this::member);
		while (!atEof()) {
			report(error("unexpected token"));
			next();
			members(root, this::member);
		}
		reportInvalidComment();
		return root;
	}

	Expr wholeExpression() {
		return whole(this::expression);
	}

	Ref wholeReference() {
		return whole(this::typeReference);
	}

	private <T> T whole(Supplier<T> rule) {
		try {
			T result = rule.get();
			if (!atEof()) throw error("unexpected text");
			reportInvalidComment();
			return result;
		} catch (SyntaxError e) {
			report(e);
			return null;
		}
	}

	private void reportInvalidComment() {
		if (raw().kind() == Token.Kind.INVALID) report(error("unterminated comment"));
	}

	private void members(Element owner, Consumer<Element> item) {
		while (true) {
			if (raw().kind() == Token.Kind.COMMENT) {
				bareComment(owner);
				continue;
			}
			if (at("}") || atEof()) return;
			int mark = pos;
			int saved = depth();
			try {
				item.accept(owner);
			} catch (SyntaxError e) {
				report(e);
				restoreDepth(saved);
				recover(mark);
			}
		}
	}

	protected void body(Element e) {
		body(e, this::member);
	}

	protected void body(Element e, Consumer<Element> item) {
		if (accept(";")) return;
		if (!at("{")) throw error("expected ';' or '{'");
		block(e, item);
	}

	protected void block(Element e, Consumer<Element> item) {
		expect("{");
		e.bodyStart = lastEnd();
		enter();
		members(e, item);
		e.bodyEnd = peek().start();
		leave();
		expect("}");
	}

	protected Element create(String metaclass, Element owner, Prefix prefix) {
		Element e = new Element(metaclass);
		e.start = prefix.start;
		e.end = prefix.start;
		prefix.applyTo(e);
		owner.add(e);
		for (Ref type : prefix.metadata) {
			Element annotation = new Element("MetadataUsage");
			annotation.start = type.start();
			annotation.end = type.end();
			annotation.types.add(type);
			e.add(annotation);
		}
		return e;
	}

	/** A cross feature is owned by the end feature that was declared after it. */
	protected void adoptCrossing(Element owner, Element crossing) {
		int at = owner.children.indexOf(crossing);
		if (at < 0 || at + 1 >= owner.children.size()) return;
		owner.children.remove(at);
		owner.children.get(at).add(crossing);
	}

	protected void finishElement(Element e) {
		e.end = lastEnd();
	}

	/** Modifiers have a fixed order and may not repeat; rank 0 is unordered. */
	protected int checkOrder(int previous, int rank) {
		if (rank == 0) return previous;
		if (rank <= previous) throw error("modifier is repeated or out of order");
		return rank;
	}

	protected String visibility() {
		return atAny("public", "private", "protected") ? next().text() : null;
	}

	/** Reads '#Type' extension prefixes. */
	protected void prefixMetadata(Prefix prefix) {
		while (at("#") && !peek(1).is("(")) {
			next();
			prefix.metadata.add(qualifiedName());
			prefix.any = true;
		}
	}

	protected void identification(Element e) {
		if (at("<")) {
			next();
			Token shortName = expectName();
			e.declaredShortName = nameOf(shortName);
			e.shortNameStart = shortName.start();
			e.shortNameEnd = shortName.end();
			expect(">");
		}
		if (atName()) {
			Token name = next();
			e.declaredName = nameOf(name);
			e.nameStart = name.start();
			e.nameEnd = name.end();
		}
	}

	/* ---- shared members ---- */

	/** Parses the members both languages spell identically; returns false if none starts here. */
	protected boolean sharedMember(Element owner, Prefix prefix) {
		if (atAny("package", "library", "standard")) packageMember(owner, prefix);
		else if (at("import")) importMember(owner, prefix, "Import");
		else if (at("alias")) aliasMember(owner, prefix);
		else if (atAny("comment", "doc", "locale")) comment(owner, prefix);
		else if (atAny("rep", "language")) textualRepresentation(owner, prefix);
		else if (at("dependency")) dependency(owner, prefix);
		else if (at("filter")) filter(owner, prefix);
		else return false;
		return true;
	}

	private void packageMember(Element owner, Prefix prefix) {
		boolean standard = accept("standard");
		boolean library = accept("library");
		if (standard && !library) throw error("expected 'library'");
		prefixMetadata(prefix);
		expect("package");
		Element e = create(library ? "LibraryPackage" : "Package", owner, prefix);
		identification(e);
		body(e);
		finishElement(e);
	}

	protected void importMember(Element owner, Prefix prefix, String kind) {
		next();
		Element e = create(kind, owner, prefix);
		// Imports are private unless stated; expose is the opposite of a public re-export.
		e.visibility = prefix.visibility == null ? "private" : prefix.visibility;
		e.importAll = accept("all");
		Ref ref = new Ref();
		if (at("$")) {
			next();
			expect("::");
			ref.global = true;
		}
		appendQualified(ref, false);
		e.target = finish(ref);
		if (at("::") && peek(1).is("*")) {
			next();
			next();
			e.importNamespace = true;
		}
		if (at("::") && peek(1).is("**")) {
			next();
			next();
			e.importRecursive = true;
		}
		e.metaclass = (e.importNamespace ? "Namespace" : "Membership") + kind;
		while (at("[")) {
			next();
			e.extraExpressions.add(expression());
			expect("]");
		}
		body(e);
		finishElement(e);
	}

	private void aliasMember(Element owner, Prefix prefix) {
		next();
		Element e = create("Membership", owner, prefix);
		identification(e);
		expect("for");
		e.target = qualifiedName();
		body(e);
		finishElement(e);
	}

	private void comment(Element owner, Prefix prefix) {
		boolean documentation = at("doc");
		Element e = create(documentation ? "Documentation" : "Comment", owner, prefix);
		if (accept("comment") || accept("doc")) {
			if (raw().kind() != Token.Kind.COMMENT) identification(e);
			if (!documentation && raw().kind() != Token.Kind.COMMENT && accept("about")) {
				do e.otherRefs.add(featureReference());
				while (accept(","));
			}
		}
		if (accept("locale")) {
			if (peek().kind() != Token.Kind.STRING) throw error("expected a locale string");
			e.language = Lexer.unquote(next().text());
		}
		commentBody(e);
		finishElement(e);
	}

	private void commentBody(Element e) {
		if (raw().kind() != Token.Kind.COMMENT) throw error("expected a comment body");
		e.body = nextRaw().text();
	}

	private void bareComment(Element owner) {
		Token t = raw();
		Element e = new Element("Comment");
		e.start = t.start();
		e.end = t.end();
		e.body = t.text();
		owner.add(e);
		nextRaw();
	}

	private void textualRepresentation(Element owner, Prefix prefix) {
		Element e = create("TextualRepresentation", owner, prefix);
		if (accept("rep")) identification(e);
		expect("language");
		if (peek().kind() != Token.Kind.STRING) throw error("expected a language string");
		e.language = Lexer.unquote(next().text());
		commentBody(e);
		finishElement(e);
	}

	private void dependency(Element owner, Prefix prefix) {
		next();
		Element e = create("Dependency", owner, prefix);
		if (at("<") || at("from") || (atName() && peek(1).is("from"))) {
			identification(e);
			expect("from");
		}
		do addEnd(e, "source", featureReference());
		while (accept(","));
		expect("to");
		do addEnd(e, "target", featureReference());
		while (accept(","));
		body(e);
		finishElement(e);
	}

	protected Element.End addEnd(Element e, String role, Ref ref) {
		Element.End end = new Element.End(role);
		end.ref = ref;
		e.ends.add(end);
		return end;
	}

	private void filter(Element owner, Prefix prefix) {
		next();
		Element e = create("ElementFilterMembership", owner, prefix);
		e.role = "filter";
		e.expression = expression();
		expect(";");
		finishElement(e);
	}

	/** 'metadata' or '@' annotation usage, shared apart from the metaclass of the usage. */
	protected void metadataUsage(Element owner, Prefix prefix, String metaclass) {
		next();
		Element e = create(metaclass, owner, prefix);
		if (at("<") || (atName() && (peek(1).is(":") || peek(1).is("defined") || peek(1).is("typed")))) {
			identification(e);
			if (!accept(":")) {
				if (!accept("defined") && !accept("typed")) throw error("expected ':'");
				expect("by");
			}
		}
		e.types.add(qualifiedName());
		if (accept("about")) {
			do e.otherRefs.add(featureReference());
			while (accept(","));
		}
		body(e, this::metadataMember);
		implicitRedefinitions(e);
		finishElement(e);
	}

	protected void metadataMember(Element owner) {
		member(owner);
	}

	/** In a metadata body a bare name redefines the metadata definition's feature. */
	private void implicitRedefinitions(Element metadata) {
		for (Element child : metadata.children) {
			if (child.declaredName == null || !child.redefines.isEmpty() || !child.isFeature()
					|| child.metaclass.equals("MetadataUsage")) continue;
			Ref ref = new Ref();
			ref.segments.add(new Ref.Segment(child.declaredName, child.nameStart, child.nameEnd, false));
			child.redefines.add(finish(ref));
			child.declaredName = null;
			child.nameStart = -1;
			child.nameEnd = -1;
		}
	}

	/* ---- feature declarations ---- */

	protected boolean atSpecialization() {
		return atAny("[", ":", ":>", ":>>", "::>", "=>", "defined", "typed", "subsets", "redefines", "references",
				"crosses", "ordered", "nonunique");
	}

	/** Typing, multiplicity and specialization clauses of a feature, in any order. */
	protected void specializationPart(Element e) {
		int from = peek().start();
		boolean consumed = false;
		while (specializationClause(e)) consumed = true;
		if (consumed) {
			e.typingStart = from;
			e.typingEnd = lastEnd();
		}
	}

	protected boolean specializationClause(Element e) {
		if (at("[")) {
			if (e.multiplicity != null) throw error("a second multiplicity is not allowed");
			e.multiplicity = multiplicity();
		} else if (at(":") || at("defined") || at("typed")) {
			if (!accept(":")) {
				next();
				expect("by");
			}
			do e.types.add(typeReference());
			while (accept(","));
		} else if (accept(":>") || accept("subsets")) {
			referenceList(e.specializes);
		} else if (accept(":>>") || accept("redefines")) {
			referenceList(e.redefines);
		} else if (accept("::>") || accept("references")) {
			e.references.add(featureReference());
		} else if (accept("=>") || accept("crosses")) {
			e.otherRefs.add(featureReference());
		} else if (accept("ordered")) {
			e.isOrdered = true;
		} else if (accept("nonunique")) {
			e.isNonunique = true;
		} else {
			return false;
		}
		return true;
	}

	protected void referenceList(List<Ref> into) {
		do into.add(featureReference());
		while (accept(","));
	}

	protected Element.Multiplicity multiplicity() {
		Element.Multiplicity m = new Element.Multiplicity();
		m.start = peek().start();
		expect("[");
		Expr bounds = expression();
		if (bounds.kind == Expr.Kind.BINARY && bounds.op.equals("..")) {
			m.lower = bounds.args.get(0);
			m.upper = bounds.args.get(1);
		} else {
			m.upper = bounds;
		}
		m.text = file.text.substring(bounds.start, bounds.end);
		expect("]");
		m.end = lastEnd();
		return m;
	}

	protected void valuePart(Element e) {
		boolean isDefault = at("default");
		if (!isDefault && !at("=") && !at(":=")) return;
		Element.FeatureValue value = new Element.FeatureValue();
		value.start = peek().start();
		if (isDefault) next();
		String operator = atAny("=", ":=") ? next().text() : null;
		value.kind = isDefault ? "default" : operator;
		value.expr = expression();
		value.end = lastEnd();
		value.text = file.text.substring(value.expr.start, value.end);
		e.value = value;
	}

	/** True if the token following the multiplicity that starts here is {@code word}. */
	protected boolean wordAfterMultiplicity(String word) {
		int ahead = 1;
		while (!peek(ahead).is("]") && peek(ahead).kind() != Token.Kind.EOF) ahead++;
		return peek(ahead + 1).is(word);
	}

	/* ---- function bodies ---- */

	/** True if the next tokens start a member rather than the result expression of a body. */
	protected boolean startsMember() {
		Token t = peek();
		if (t.kind() == Token.Kind.SYMBOL) {
			return switch (t.text()) {
				case "<", ":", ":>", ":>>", "::>", "[", "@", ";" -> true;
				case "#" -> !peek(1).is("(");
				default -> false;
			};
		}
		if (isName(t)) return namedMemberFollows();
		return t.kind() == Token.Kind.NAME && !isExpressionWord(t.text());
	}

	private static boolean isExpressionWord(String word) {
		return switch (word) {
			case "if", "not", "true", "false", "null", "all", "new", "hastype", "istype", "as", "meta" -> true;
			default -> false;
		};
	}

	private boolean namedMemberFollows() {
		int ahead = 1;
		if (peek(ahead).is("[")) {
			int open = 0;
			do {
				Token t = peek(ahead++);
				if (t.kind() == Token.Kind.EOF) return false;
				if (t.is("[")) open++;
				else if (t.is("]")) open--;
			} while (open > 0);
		}
		Token t = peek(ahead);
		return t.is(":") || t.is(":>") || t.is(":>>") || t.is("::>") || t.is(";") || t.is("=") || t.is(":=")
				|| t.is("defined") || t.is("redefines") || t.is("subsets") || t.is("references") || t.is("ordered")
				|| t.is("nonunique") || t.is("{") || t.is("default");
	}

	/** Member of a calculation-like body: a normal member or the trailing result expression. */
	protected void resultOrMember(Element owner) {
		int mark = pos;
		String visibility = visibility();
		boolean isMember = startsMember();
		pos = mark;
		if (isMember) {
			member(owner);
			return;
		}
		if (visibility != null) next();
		Expr result = expression();
		while (raw().kind() == Token.Kind.COMMENT) nextRaw();
		if (!at("}")) throw error("expected '}' after the result expression");
		if (owner.expression != null) throw error("a body has only one result expression");
		owner.expression = result;
	}

	@Override
	protected void expressionBody(Element body) {
		block(body, this::resultOrMember);
	}
}
