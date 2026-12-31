package com.adia.sysmlv2.syntax;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;

/** Recursive descent parser for the SysML v2 textual notation. */
public final class SysmlParser extends SysmlBehaviorParser {
	/** Keywords that introduce both a definition ('kw def') and a usage, mapped to the metaclass stem. */
	private static final Map<String, String> KINDS = Map.ofEntries(Map.entry("attribute", "Attribute"),
			Map.entry("enum", "Enumeration"), Map.entry("occurrence", "Occurrence"), Map.entry("item", "Item"),
			Map.entry("part", "Part"), Map.entry("port", "Port"), Map.entry("connection", "Connection"),
			Map.entry("interface", "Interface"), Map.entry("allocation", "Allocation"), Map.entry("flow", "Flow"),
			Map.entry("action", "Action"), Map.entry("state", "State"), Map.entry("calc", "Calculation"),
			Map.entry("constraint", "Constraint"), Map.entry("requirement", "Requirement"),
			Map.entry("concern", "Concern"), Map.entry("case", "Case"), Map.entry("analysis", "AnalysisCase"),
			Map.entry("verification", "VerificationCase"), Map.entry("view", "View"),
			Map.entry("viewpoint", "Viewpoint"), Map.entry("rendering", "Rendering"));

	public SysmlParser(SourceFile file, List<Diagnostic> diagnostics) {
		super(file, diagnostics);
	}

	@Override
	protected void member(Element owner) {
		Prefix prefix = new Prefix(peek().start());
		visibility(prefix);
		prefixMetadata(prefix);
		if (at("expose")) {
			importMember(owner, prefix, "Expose");
			return;
		}
		if (sharedMember(owner, prefix)) return;
		modifiers(prefix);
		if (at("metadata") && !peek(1).is("def") || at("@")) {
			metadataUsage(owner, prefix, "MetadataUsage");
		} else if (prefix.isEnd) {
			endMember(owner, prefix);
		} else if (!behaviorMember(owner, prefix) && !caseMember(owner, prefix) && !assertion(owner, prefix)
				&& !connector(owner, prefix)) {
			definitionOrUsage(owner, prefix);
		}
	}

	private void modifiers(Prefix prefix) {
		int rank = 0;
		while (true) {
			rank = checkOrder(rank, modifierRank(peek().text()));
			if (at("variant")) prefix.role = modifier(prefix, "variant");
			else if (atAny("in", "out", "inout")) prefix.direction = modifier(prefix, "direction");
			else if (at("derived")) prefix.isDerived = flag(prefix, "derived");
			else if (at("abstract")) prefix.isAbstract = flag(prefix, "abstract");
			else if (at("variation")) prefix.isVariation = flag(prefix, "variation");
			else if (at("constant")) prefix.isConstant = flag(prefix, "constant");
			else if (at("ref")) prefix.isReference = flag(prefix, "reference");
			else if (at("end")) prefix.isEnd = flag(prefix, "end");
			else if (at("individual")) prefix.isIndividual = flag(prefix, "individual");
			else if (atAny("snapshot", "timeslice")) prefix.portionKind = modifier(prefix, "portion");
			else if (at("#") && !peek(1).is("(")) prefixMetadata(prefix);
			else return;
			prefix.any = true;
		}
	}

	private boolean flag(Prefix prefix, String clause) {
		modifier(prefix, clause);
		return true;
	}

	private static int modifierRank(String word) {
		return switch (word) {
			case "in", "out", "inout" -> 1;
			case "derived" -> 2;
			case "abstract", "variation" -> 3;
			case "constant" -> 4;
			case "ref" -> 5;
			default -> 0;
		};
	}

	/** An end may declare a crossing feature before the keyword of the end feature itself. */
	private void endMember(Element owner, Prefix prefix) {
		if (atKeywordMember()) {
			definitionOrUsage(owner, prefix);
			return;
		}
		Element e = create("ReferenceUsage", owner, prefix);
		usageDeclaration(e);
		if (atKeywordMember()) {
			e.role = "crossing";
			finishElement(e);
			modifiers(prefix);
			if (!connector(owner, prefix)) definitionOrUsage(owner, prefix);
			adoptCrossing(owner, e);
		} else {
			usageCompletion(e);
		}
	}

	private boolean atKeywordMember() {
		Token t = peek();
		return t.is("#") || t.kind() == Token.Kind.NAME && (KINDS.containsKey(t.text()) || t.is("ref") || t.is("event")
				|| t.is("individual") || t.is("snapshot") || t.is("timeslice")
				|| t.is("connect") || t.is("binding") || t.is("succession") || t.is("message") || t.is("use"));
	}

	/* ---- requirement, case and view members ---- */

	private boolean caseMember(Element owner, Prefix prefix) {
		switch (peek().kind() == Token.Kind.NAME ? peek().text() : "") {
			case "subject" -> roleUsage(owner, prefix, "subject", "ReferenceUsage");
			case "actor" -> roleUsage(owner, prefix, "actor", "PartUsage");
			case "stakeholder" -> roleUsage(owner, prefix, "stakeholder", "PartUsage");
			case "objective" -> roleUsage(owner, prefix, "objective", "RequirementUsage");
			case "return" -> returnMember(owner, prefix);
			case "assume", "require" -> requirementConstraint(owner, prefix);
			case "frame" -> referencingMember(owner, prefix, "frame", "concern", "ConcernUsage");
			case "verify" -> referencingMember(owner, prefix, "verify", "requirement", "RequirementUsage");
			case "render" -> referencingMember(owner, prefix, "render", "rendering", "RenderingUsage");
			default -> {
				return false;
			}
		}
		return true;
	}

	private void roleUsage(Element owner, Prefix prefix, String role, String metaclass) {
		modifier(prefix, "role");
		prefix.role = role;
		if (role.equals("subject")) prefix.direction = "in";
		Element e = create(metaclass, owner, prefix);
		usageDeclaration(e);
		valuePart(e);
		body(e);
		finishElement(e);
	}

	private void returnMember(Element owner, Prefix prefix) {
		modifier(prefix, "role");
		prefix.role = "return";
		prefix.direction = "out";
		modifiers(prefix);
		definitionOrUsage(owner, prefix);
	}

	private void requirementConstraint(Element owner, Prefix prefix) {
		prefix.role = modifier(prefix, "role");
		prefixMetadata(prefix);
		if (at("requirement")) {
			definitionOrUsage(owner, prefix);
			return;
		}
		if (misplacedCondition()) return;
		Element e = create("ConstraintUsage", owner, prefix);
		referenceOrDeclaration(e, "constraint");
		usageCompletion(e);
	}

	private void referencingMember(Element owner, Prefix prefix, String role, String keyword, String metaclass) {
		modifier(prefix, "role");
		prefix.role = role;
		Element e = create(metaclass, owner, prefix);
		referenceOrDeclaration(e, keyword);
		usageCompletion(e);
	}

	/* ---- assertions and performed usages ---- */

	private boolean assertion(Element owner, Prefix prefix) {
		if (atAny("assert", "not", "satisfy")) {
			assertMember(owner, prefix);
		} else if (at("perform")) {
			performed(owner, prefix, "action", "PerformActionUsage");
		} else if (at("exhibit")) {
			performed(owner, prefix, "state", "ExhibitStateUsage");
		} else if (at("include")) {
			include(owner, prefix);
		} else if (at("event")) {
			performed(owner, prefix, "occurrence", "EventOccurrenceUsage");
		} else {
			return false;
		}
		return true;
	}

	private void assertMember(Element owner, Prefix prefix) {
		boolean asserted = at("assert");
		if (asserted) modifier(prefix, "assert");
		boolean negated = at("not");
		if (negated) modifier(prefix, "negated");
		if (at("satisfy")) {
			modifier(prefix, "role");
			satisfy(owner, prefix, negated);
			return;
		}
		if (!asserted) throw error("expected 'satisfy'");
		if (misplacedCondition()) return;
		Element e = create("AssertConstraintUsage", owner, prefix);
		e.isNegated = negated;
		referenceOrDeclaration(e, "constraint");
		usageCompletion(e);
	}

	private void satisfy(Element owner, Prefix prefix, boolean negated) {
		Element e = create("SatisfyRequirementUsage", owner, prefix);
		e.isNegated = negated;
		referenceOrDeclaration(e, "requirement");
		valuePart(e);
		for (var reference : e.references) addEnd(e, "target", reference);
		if (at("by")) {
			int from = next().start();
			addEnd(e, "by", featureReference());
			e.mark("by", from, lastEnd());
		}
		usageBody(e);
		finishElement(e);
	}

	private void performed(Element owner, Prefix prefix, String keyword, String metaclass) {
		modifier(prefix, "role");
		Element e = create(metaclass, owner, prefix);
		referenceOrDeclaration(e, keyword);
		if (metaclass.equals("ExhibitStateUsage")) e.isParallel = accept(e, "parallel", "parallel");
		usageCompletion(e);
	}

	private void include(Element owner, Prefix prefix) {
		modifier(prefix, "role");
		Element e = create("IncludeUseCaseUsage", owner, prefix);
		if (at("use")) {
			int from = next().start();
			expect("case");
			e.mark("keyword", from, lastEnd());
			usageDeclaration(e);
		} else {
			referenceTo(e);
			specializationPart(e);
		}
		usageCompletion(e);
	}

	/* ---- connectors ---- */

	private boolean connector(Element owner, Prefix prefix) {
		if (at("connect")) {
			Token word = next();
			Element e = create("ConnectionUsage", owner, prefix);
			e.mark("keyword", word.start(), word.end());
			connection(e, true);
		} else if (at("bind")) {
			binding(create("BindingConnectorAsUsage", owner, prefix));
		} else if (at("binding")) {
			Token word = next();
			Element e = create("BindingConnectorAsUsage", owner, prefix);
			e.mark("keyword", word.start(), word.end());
			if (!at("bind")) usageDeclaration(e);
			if (!at("bind")) throw error("expected 'bind'");
			binding(e);
		} else if (at("message") || at("flow") && !peek(1).is("def")) {
			Token word = next();
			Element e = create("FlowUsage", owner, prefix);
			e.mark("keyword", word.start(), word.end());
			e.isMessage = word.is("message");
			flowClause(e);
		} else if (at("allocate")) {
			Token word = next();
			Element e = create("AllocationUsage", owner, prefix);
			e.mark("keyword", word.start(), word.end());
			allocationEnds(e);
		} else {
			return false;
		}
		return true;
	}

	private void binding(Element e) {
		expect(e, "bind", "connect");
		binaryEnds(e, "=");
		usageBody(e);
		finishElement(e);
	}

	private void connection(Element e, boolean connected) {
		if (connected) connectorPart(e);
		valuePart(e);
		usageBody(e);
		finishElement(e);
	}

	private void allocationEnds(Element e) {
		connectorPart(e);
		usageBody(e);
		finishElement(e);
	}

	/** 'connection', 'interface' and 'allocation' usages, which may name their ends. */
	private void connectorUsage(Element e) {
		if (e.metaclass.equals("InterfaceUsage") && (chainFollowedBy("to") || at("("))) {
			connection(e, true);
			return;
		}
		usageDeclaration(e);
		valuePart(e);
		if (e.metaclass.equals("AllocationUsage")) {
			connection(e, accept(e, "allocate", "connect"));
		} else {
			connection(e, accept(e, "connect", "connect"));
		}
	}

	/* ---- definitions and usages ---- */

	private void definitionOrUsage(Element owner, Prefix prefix) {
		int from = peek().start();
		String stem = keywordStem();
		if (stem == null) {
			bareMember(owner, prefix);
		} else if (accept("def")) {
			prefix.marks.add(new Element.Mark("keyword", from, lastEnd()));
			definition(owner, prefix, stem);
		} else {
			prefix.marks.add(new Element.Mark("keyword", from, lastEnd()));
			usage(owner, prefix, stem);
		}
	}

	/** Consumes the kind keyword, if any, and returns the metaclass stem. */
	private String keywordStem() {
		if (at("use")) {
			next();
			expect("case");
			return "UseCase";
		}
		if (at("metadata")) {
			next();
			return "Metadata";
		}
		if (peek().kind() != Token.Kind.NAME) return null;
		String stem = KINDS.get(peek().text());
		if (stem != null) next();
		return stem;
	}

	/** A member without a kind keyword: a reference usage, enumeration value or portion. */
	private void bareMember(Element owner, Prefix prefix) {
		boolean occurrence = prefix.isIndividual || prefix.portionKind != null;
		if (at("def")) {
			if (!prefix.isIndividual && prefix.metadata.isEmpty()) throw error("expected a definition keyword");
			modifier(prefix, "keyword");
			definition(owner, prefix, "Occurrence");
			return;
		}
		boolean enumerated = owner.metaclass.equals("EnumerationDefinition");
		boolean declares = atName() || at("<") || atSpecialization();
		boolean valueOnly = enumerated && atAny("=", ":=", "default");
		if (!declares && !valueOnly && !prefix.any) throw error("expected a member");
		String metaclass = occurrence ? "OccurrenceUsage" : enumerated ? "EnumerationUsage" : "ReferenceUsage";
		Element e = create(metaclass, owner, prefix);
		usageDeclaration(e);
		if ("variant".equals(e.role) && e.declaredName != null && e.types.isEmpty() && e.references.isEmpty()) {
			variantReference(e);
		}
		usageCompletion(e);
	}

	/** 'variant x;' refers to the existing usage x rather than declaring a new one. */
	private void variantReference(Element e) {
		var ref = new com.adia.sysmlv2.model.Ref();
		ref.segments.add(new com.adia.sysmlv2.model.Ref.Segment(e.declaredName, e.nameStart, e.nameEnd, false));
		e.references.add(finish(ref));
		e.declaredName = null;
		e.nameStart = -1;
		e.nameEnd = -1;
	}

	private void definition(Element owner, Prefix prefix, String stem) {
		Element e = create(stem + "Definition", owner, prefix);
		identification(e);
		int from = peek().start();
		if (accept(":>") || accept("specializes")) {
			referenceList(e.specializes);
			e.typingStart = from;
			e.typingEnd = lastEnd();
			e.mark("specializes", from, lastEnd());
		}
		if (stem.equals("State")) e.isParallel = accept(e, "parallel", "parallel");
		body(e, stem.equals("Enumeration") ? this::member
				: isCalculation(e.metaclass) ? this::resultOrMember : this::member);
		finishElement(e);
	}

	private void usage(Element owner, Prefix prefix, String stem) {
		Element e = create(stem + "Usage", owner, prefix);
		switch (stem) {
			case "Connection", "Interface", "Allocation" -> connectorUsage(e);
			case "Action" -> actionUsage(owner, prefix, e);
			default -> {
				usageDeclaration(e);
				valuePart(e);
				if (stem.equals("State")) e.isParallel = accept(e, "parallel", "parallel");
				usageBody(e);
				finishElement(e);
			}
		}
	}

	private void actionUsage(Element owner, Prefix prefix, Element e) {
		usageDeclaration(e);
		if (atAny("accept", "send", "assign", "if", "while", "loop", "for", "terminate")) {
			actionNode(owner, prefix, e);
		} else {
			usageCompletion(e);
		}
	}
}
