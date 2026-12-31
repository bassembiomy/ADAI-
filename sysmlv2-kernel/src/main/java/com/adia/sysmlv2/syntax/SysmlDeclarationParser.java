package com.adia.sysmlv2.syntax;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;

/** Usage declarations and connector ends used by all SysML members. */
abstract class SysmlDeclarationParser extends NamespaceParser {
	SysmlDeclarationParser(SourceFile file, List<Diagnostic> diagnostics) {
		super(file, Keywords.SYSML, diagnostics);
	}

	protected void usageDeclaration(Element e) {
		identification(e);
		specializationPart(e);
	}

	/** A declaration that may instead reference an existing feature, as in 'perform a.b'. */
	protected void referenceOrDeclaration(Element e, String keyword) {
		if (keyword != null && accept(e, keyword, "keyword")) {
			usageDeclaration(e);
		} else {
			referenceTo(e);
			specializationPart(e);
		}
	}

	/**
	 * 'require constraint a.b { }': what stands before the braces reads as a condition, which a constraint has between
	 * them. It is reported once and skipped whole, so that nothing is made of the misread name.
	 */
	protected boolean misplacedCondition() {
		if (!at("constraint")) return false;
		int ahead = conditionEnd();
		if (!peek(ahead).is("{") || !readsAsCondition(ahead)) return false;
		int start = peek(1).start();
		String condition = file.text.substring(start, peek(ahead - 1).end());
		int from = peek().start();
		for (int i = 0; i < ahead; i++) next();
		int end = skipBlock();
		report(misplaced(condition, from, start, end));
		return true;
	}

	/** How far ahead the '{', ';' or '}' stands that ends what follows 'constraint'. */
	private int conditionEnd() {
		int depth = 0;
		int ahead = 1;
		for (; peek(ahead).kind() != Token.Kind.EOF; ahead++) {
			Token t = peek(ahead);
			if (t.is("(") || t.is("[")) depth++;
			else if (t.is(")") || t.is("]")) depth--;
			else if (depth <= 0 && (t.is("{") || t.is(";") || t.is("}"))) break;
		}
		return ahead;
	}

	/** An expression that is more than a name with its multiplicity, which would declare the constraint. */
	private boolean readsAsCondition(int end) {
		if (end == 1 || isName(peek(1)) && (end == 2 || peek(2).is("[") && peek(end - 1).is("]"))) return false;
		String text = file.text.substring(peek(1).start(), peek(end - 1).end());
		return Parsers.expression(new SourceFile("fragment.sysml", text)) != null;
	}

	/** Takes a balanced '{...}'; the offset behind it, or -1 when it holds more than 'true' or is not closed. */
	private int skipBlock() {
		next();
		boolean empty = at("}") || at("true") && peek(1).is("}");
		for (int depth = 1; depth > 0; ) {
			if (atEof()) return -1;
			Token t = next();
			if (t.is("{")) depth++;
			else if (t.is("}")) depth--;
		}
		return empty ? lastEnd() : -1;
	}

	private Diagnostic misplaced(String condition, int from, int start, int end) {
		String written = "{ " + condition + " }";
		Diagnostic found = Diagnostic.error("SYNTAX", "the condition of a constraint stands between the braces", file,
				start, start + condition.length(), null)
				.withFix("Write it inside them, for example 'require constraint " + written + "'.");
		// Only an empty body or 'true' can give way to the condition without losing anything.
		if (end < 0) return found;
		return found.withRepairs(List.of(Repair.replace(SureRepairs.INTO_BRACES, file, from, end,
				"constraint " + written)));
	}

	/** Value and body common to every usage. */
	protected void usageCompletion(Element e) {
		valuePart(e);
		usageBody(e);
		finishElement(e);
	}

	protected void usageBody(Element e) {
		body(e, isCalculation(e.metaclass) ? this::resultOrMember : this::member);
	}

	protected static boolean isCalculation(String metaclass) {
		String base = metaclass.endsWith("Definition") ? metaclass.substring(0, metaclass.length() - 10)
				: metaclass.endsWith("Usage") ? metaclass.substring(0, metaclass.length() - 5) : metaclass;
		return switch (base) {
			case "Calculation", "Constraint", "AssertConstraint", "Case", "AnalysisCase", "VerificationCase",
					"UseCase", "IncludeUseCase" -> true;
			default -> false;
		};
	}

	/* ---- connector ends ---- */

	/** True if a name or chain starts here and is followed by one of {@code followers}. */
	protected boolean chainFollowedBy(String... followers) {
		if (!atReference()) return false;
		int ahead = 1;
		while ((peek(ahead).is(".") || peek(ahead).is("::")) && isName(peek(ahead + 1))) ahead += 2;
		for (String follower : followers) {
			if (peek(ahead).is(follower)) return true;
		}
		return false;
	}

	protected Element.End connectorEnd(Element e, String role) {
		int from = peek().start();
		Element.Multiplicity multiplicity = at("[") ? multiplicity() : null;
		String name = null;
		if (atName() && (peek(1).is("::>") || peek(1).is("references"))) {
			name = nameOf(next());
			next();
		}
		Element.End end = addEnd(e, role, featureReference());
		end.name = name;
		end.multiplicity = multiplicity == null && at("[") ? multiplicity() : multiplicity;
		end.start = from;
		end.end = lastEnd();
		return end;
	}

	protected void binaryEnds(Element e, String separator) {
		int from = peek().start();
		connectorEnd(e, "source");
		if (separator.equals("to")) expect(e, separator, "to");
		else expect(separator);
		connectorEnd(e, "target");
		e.mark("ends", from, lastEnd());
	}

	/** 'connect a to b' or 'connect (a, b, c)'. */
	protected void connectorPart(Element e) {
		if (at("(")) {
			int from = next().start();
			do connectorEnd(e, "end");
			while (accept(","));
			expect(")");
			e.mark("ends", from, lastEnd());
		} else {
			binaryEnds(e, "to");
		}
	}

	/** The source of a succession or transition that names no predecessor: the previous action or state. */
	protected Element.End previousEnd(Element e, Element previous) {
		Element.End end = new Element.End("source");
		if (previous == null) throw error("nothing precedes this succession");
		if (previous.target != null) {
			end.ref = previous.target;
		} else {
			end.element = previous;
		}
		e.ends.add(end);
		return end;
	}

	protected Element previousNode(Element owner, Element current) {
		for (int i = owner.children.size() - 1; i >= 0; i--) {
			Element child = owner.children.get(i);
			if (child == current) continue;
			if ("initial".equals(child.role) || "entry".equals(child.role)
					|| child.metaclass.endsWith("Usage") && !isEdge(child.metaclass)
					&& !child.metaclass.equals("MetadataUsage") && !child.metaclass.equals("AttributeUsage")
					|| child.metaclass.endsWith("Node")) {
				return child;
			}
		}
		return null;
	}

	private static boolean isEdge(String metaclass) {
		return switch (metaclass) {
			case "SuccessionAsUsage", "TransitionUsage", "FlowUsage", "SuccessionFlowUsage",
					"BindingConnectorAsUsage", "ConnectionUsage" -> true;
			default -> false;
		};
	}

}
