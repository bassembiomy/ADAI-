package com.adia.sysmlv2.syntax;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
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
