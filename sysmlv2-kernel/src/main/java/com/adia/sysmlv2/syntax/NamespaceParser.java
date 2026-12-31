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
			reportStray(root);
			next();
			members(root, this::member);
		}
		reportInvalidComment();
		return root;
	}

	/** What the members of the top level stop at, short of the end: a '}' that closes nothing. */
	private void reportStray(Element root) {
		Diagnostic named = at("}") ? StrayBrace.of(file, root, peek()) : null;
		if (named == null) report(error("unexpected token"));
		else report(named);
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
		if (accept(e, ";", "body")) return;
		if (!at("{")) throw error("expected ';' or '{'");
		block(e, item);
	}

	protected void block(Element e, Consumer<Element> item) {
		int from = peek().start();
		expect("{");
		e.bodyStart = lastEnd();
		enter();
		members(e, item);
		e.bodyEnd = peek().start();
		leave();
		expect("}");
		e.mark("body", from, lastEnd());
	}

	protected Element create(String metaclass, Element owner, Prefix prefix) {
		Element e = new Element(metaclass);
		e.start = prefix.start;
		e.end = prefix.start;
		prefix.applyTo(e);
		owner.add(e);
		for (int i = 0; i < prefix.metadata.size(); i++) {
			Ref type = prefix.metadata.get(i);
			Element annotation = new Element("MetadataUsage");
			e.mark("keywords", prefix.hashes.get(i), type.end());
			annotation.mark("keywords", prefix.hashes.get(i), type.end());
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

	protected void visibility(Prefix prefix) {
		if (!atAny("public", "private", "protected")) return;
		Token t = next();
		prefix.visibility = t.text();
		prefix.marks.add(new Element.Mark("visibility", t.start(), t.end()));
	}

	/** Takes a prefix keyword and records it. */
	protected String modifier(Prefix prefix, String clause) {
		Token t = next();
		prefix.marks.add(new Element.Mark(clause, t.start(), t.end()));
		return t.text();
	}

	/** Reads '#Type' extension prefixes. */
	protected void prefixMetadata(Prefix prefix) {
		while (at("#") && !peek(1).is("(")) {
			prefix.hashes.add(next().start());
			prefix.metadata.add(qualifiedName());
			prefix.any = true;
		}
	}

	protected void identification(Element e) {
		if (at("<")) {
			int from = next().start();
			Token shortName = expectName();
			e.declaredShortName = nameOf(shortName);
			e.shortNameStart = shortName.start();
			e.shortNameEnd = shortName.end();
			expect(">");
			e.mark("shortName", from, lastEnd());
		}
		if (atName()) {
			Token name = keyword(e, "name");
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
		Element written = new Element("Package");
		boolean standard = accept(written, "standard", "standard");
		boolean library = accept(written, "library", "library");
		if (standard && !library) throw error("expected 'library'");
		prefixMetadata(prefix);
		expect(written, "package", "keyword");
		Element e = create(library ? "LibraryPackage" : "Package", owner, prefix);
		e.marks.addAll(written.marks);
		e.isStandard = standard;
		identification(e);
		body(e);
		finishElement(e);
	}

	protected void importMember(Element owner, Prefix prefix, String kind) {
		Token introducer = next();
		Element e = create(kind, owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
		// Imports are private unless stated; expose is the opposite of a public re-export.
		e.visibility = prefix.visibility == null ? "private" : prefix.visibility;
		e.importAll = accept(e, "all", "importAll");
		Ref ref = new Ref();
		if (at("$")) {
			next();
			expect("::");
			ref.global = true;
		}
		appendQualified(ref, false);
		e.target = finish(ref);
		if (at("::") && peek(1).is("*")) {
			int from = next().start();
			next();
			e.importNamespace = true;
			e.mark("namespace", from, lastEnd());
		}
		if (at("::") && peek(1).is("**")) {
			int from = next().start();
			next();
			e.importRecursive = true;
			e.mark("recursive", from, lastEnd());
		}
		e.mark("target", e.target.start(), lastEnd());
		e.metaclass = (e.importNamespace ? "Namespace" : "Membership") + kind;
		while (at("[")) {
			int from = next().start();
			e.extraExpressions.add(expression());
			expect("]");
			e.mark("filter", from, lastEnd());
		}
		body(e);
		finishElement(e);
	}

	private void aliasMember(Element owner, Prefix prefix) {
		Token introducer = next();
		Element e = create("Membership", owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
		identification(e);
		int from = expect("for").start();
		e.target = qualifiedName();
		e.mark("for", from, lastEnd());
		body(e);
		finishElement(e);
	}

	private void comment(Element owner, Prefix prefix) {
		boolean documentation = at("doc");
		Element e = create(documentation ? "Documentation" : "Comment", owner, prefix);
		if (accept(e, "comment", "keyword") || accept(e, "doc", "keyword")) {
			if (raw().kind() != Token.Kind.COMMENT) identification(e);
			if (!documentation && raw().kind() != Token.Kind.COMMENT) about(e);
		}
		if (at("locale")) {
			int from = next().start();
			if (peek().kind() != Token.Kind.STRING) throw error("expected a locale string");
			e.language = Lexer.unquote(next().text());
			e.mark("locale", from, lastEnd());
		}
		commentBody(e);
		finishElement(e);
	}

	/** 'about a, b', after which a comment or a metadata usage names what it annotates. */
	private void about(Element e) {
		if (!at("about")) return;
		int from = next().start();
		do {
			Ref ref = featureReference();
			e.otherRefs.add(ref);
			e.about.add(ref);
		} while (accept(","));
		e.mark("about", from, lastEnd());
	}

	private void commentBody(Element e) {
		if (raw().kind() != Token.Kind.COMMENT) throw error("expected a comment body");
		Token t = nextRaw();
		e.body = t.text();
		e.mark("text", t.start(), t.end());
	}

	private void bareComment(Element owner) {
		Token t = raw();
		Element e = new Element("Comment");
		e.start = t.start();
		e.end = t.end();
		e.body = t.text();
		e.mark("text", t.start(), t.end());
		owner.add(e);
		nextRaw();
	}

	private void textualRepresentation(Element owner, Prefix prefix) {
		Element e = create("TextualRepresentation", owner, prefix);
		if (accept(e, "rep", "keyword")) identification(e);
		int from = expect("language").start();
		if (peek().kind() != Token.Kind.STRING) throw error("expected a language string");
		e.language = Lexer.unquote(next().text());
		e.mark("language", from, lastEnd());
		commentBody(e);
		finishElement(e);
	}

	private void dependency(Element owner, Prefix prefix) {
		Token introducer = next();
		Element e = create("Dependency", owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
		int from = -1;
		if (at("<") || at("from") || (atName() && peek(1).is("from"))) {
			identification(e);
			from = expect("from").start();
		}
		if (from < 0) from = peek().start();
		do addEnd(e, "source", featureReference());
		while (accept(","));
		e.mark("from", from, lastEnd());
		int to = expect("to").start();
		do addEnd(e, "target", featureReference());
		while (accept(","));
		e.mark("to", to, lastEnd());
		body(e);
		finishElement(e);
	}

	protected Element.End addEnd(Element e, String role, Ref ref) {
		Element.End end = new Element.End(role);
		end.ref = ref;
		end.start = ref.start();
		end.end = ref.end();
		e.ends.add(end);
		return end;
	}

	private void filter(Element owner, Prefix prefix) {
		Token introducer = next();
		Element e = create("ElementFilterMembership", owner, prefix);
		e.role = "filter";
		e.expression = expression();
		e.mark("condition", introducer.start(), lastEnd());
		expect(";");
		finishElement(e);
	}

	/** 'metadata' or '@' annotation usage, shared apart from the metaclass of the usage. */
	protected void metadataUsage(Element owner, Prefix prefix, String metaclass) {
		Token introducer = next();
		Element e = create(metaclass, owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
		if (at("<") || (atName() && (peek(1).is(":") || peek(1).is("defined") || peek(1).is("typed")))) {
			identification(e);
		}
		int from = peek().start();
		if (e.declaredName != null || e.declaredShortName != null) {
			if (!accept(":")) {
				if (!accept("defined") && !accept("typed")) throw error("expected ':'");
				expect("by");
			}
		}
		e.types.add(qualifiedName());
		e.mark("typedBy", from, lastEnd());
		about(e);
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
		int from = peek().start();
		String clause;
		if (at("[")) {
			if (e.multiplicity != null) throw error("a second multiplicity is not allowed");
			e.multiplicity = multiplicity();
			clause = "multiplicity";
		} else if (at(":") || at("defined") || at("typed")) {
			if (!accept(":")) {
				next();
				expect("by");
			}
			do e.types.add(typeReference());
			while (accept(","));
			clause = "typedBy";
		} else if (accept(":>") || accept("subsets")) {
			referenceList(e.specializes);
			clause = "specializes";
		} else if (accept(":>>") || accept("redefines")) {
			referenceList(e.redefines);
			clause = "redefines";
		} else if (accept("::>") || accept("references")) {
			e.references.add(featureReference());
			clause = "references";
		} else if (accept("=>") || accept("crosses")) {
			Ref crossed = featureReference();
			e.otherRefs.add(crossed);
			e.crosses.add(crossed);
			clause = "crosses";
		} else if (accept("ordered")) {
			e.isOrdered = true;
			clause = "ordered";
		} else if (accept("nonunique")) {
			e.isNonunique = true;
			clause = "nonunique";
		} else {
			return false;
		}
		e.mark(clause, from, lastEnd());
		return true;
	}

	/** A feature named without a keyword, as in 'perform a.b'. */
	protected void referenceTo(Element e) {
		int from = peek().start();
		e.references.add(featureReference());
		e.mark("references", from, lastEnd());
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
		value.isDefault = isDefault;
		value.operator = operator;
		value.expr = expression();
		value.end = lastEnd();
		value.text = file.text.substring(value.expr.start, value.end);
		e.value = value;
		e.mark("value", value.start, value.end);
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
