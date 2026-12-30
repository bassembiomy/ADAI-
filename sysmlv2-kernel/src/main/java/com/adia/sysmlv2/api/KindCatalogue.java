package com.adia.sysmlv2.api;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/** Every element kind that can be created, with its graphical symbol and text template. */
public final class KindCatalogue {
	private static final List<Kind> KINDS = new ArrayList<>();

	private static final List<String> ANY = List.of();
	private static final List<String> STEP_BODIES = List.of("ActionDefinition", "ActionUsage", "PerformActionUsage",
			"IfActionUsage", "WhileLoopActionUsage", "ForLoopActionUsage");
	private static final List<String> STATES = List.of("StateDefinition", "StateUsage", "ExhibitStateUsage");
	private static final List<String> REQUIREMENTS = List.of("RequirementDefinition", "RequirementUsage");
	private static final List<String> CASES = List.of("UseCaseDefinition", "CaseDefinition", "AnalysisCaseDefinition",
			"VerificationCaseDefinition", "UseCaseUsage", "CaseUsage", "AnalysisCaseUsage", "VerificationCaseUsage");
	/** A case is an action too, so it has steps; so have the blocks of an if or a loop. */
	private static final List<String> ACTIONS = join(STEP_BODIES, CASES);
	private static final List<String> CONCERNS = List.of("ConcernDefinition", "ConcernUsage", "ViewpointDefinition",
			"ViewpointUsage");
	private static final List<String> STATEMENTS = join(REQUIREMENTS, CONCERNS);
	private static final List<String> SUBJECT_OWNERS = join(STATEMENTS, CASES);
	private static final List<String> COMPUTATIONS = List.of("CalculationDefinition", "CalculationUsage",
			"ConstraintDefinition", "ConstraintUsage", "AssertConstraintUsage");
	private static final List<String> RESULT_OWNERS = join(CASES, COMPUTATIONS);
	private static final List<String> PARAMETER_OWNERS = join(join(ACTIONS, COMPUTATIONS), List.of("PortDefinition",
			"PortUsage"));
	private static final List<String> FILTERED = List.of("Package", "LibraryPackage", "ViewDefinition", "ViewUsage");
	private static final List<String> ENUMERATIONS = List.of("EnumerationDefinition");
	private static final List<String> VIEWS = List.of("ViewDefinition", "ViewUsage");
	private static final List<String> OCCURRENCES = List.of("OccurrenceDefinition", "OccurrenceUsage",
			"ItemDefinition", "ItemUsage", "PartDefinition", "PartUsage");

	private static final List<String> ROLE_KINDS = List.of("subject", "actor", "stakeholder", "objective",
			"assume-constraint", "require-constraint", "frame", "verify", "entry-action", "do-action", "exit-action",
			"return", "render");
	/** Kinds whose metaclass says nothing about them: they are labelled by their title. */
	private static final List<String> TITLED = List.of("input", "output", "else-branch", "filter", "membership-expose",
			"variant-ref");

	static {
		namespaces();
		structure();
		behavior();
		states();
		cases();
		requirements();
		viewsAndMetadata();
		further();
		kerml();
	}

	private KindCatalogue() {
	}

	public static List<Kind> kinds() {
		return Collections.unmodifiableList(KINDS);
	}

	static List<Map<String, Object>> asJson() {
		return KINDS.stream().map(k -> {
			Map<String, Object> out = ElementView.object("kind", k.kind(), "keyword", k.keyword(), "metaclass",
					k.metaclass(), "label", k.label(), "group", k.group(), "language", k.language(), "isDefinition",
					k.isDefinition(), "needsEnds", k.needsEnds(), "symbol", k.symbol(), "template", k.template(), "title", k.title(), "description", k.description());
			if (!k.ownerKinds().isEmpty()) out.put("ownerKinds", k.ownerKinds());
			return out;
		}).toList();
	}

	private static List<String> join(List<String> a, List<String> b) {
		List<String> all = new ArrayList<>(a);
		all.addAll(b);
		return List.copyOf(all);
	}

	private static void add(String kind, String keyword, String metaclass, String group, String symbol,
			List<String> owners, String template) {
		boolean needsEnds = template.contains("{source}") || template.contains("{target}");
		boolean isDefinition = metaclass.endsWith("Definition") || group.equals("kerml")
				&& com.adia.sysmlv2.model.Metaclasses.isKermlType(metaclass);
		String language = group.equals("kerml") ? "kerml" : "sysml";
		String label = label(metaclass, kind);
		KINDS.add(new Kind(kind, keyword, metaclass, label, group, language, isDefinition, needsEnds, owners, symbol,
				template, KindWords.title(kind, label), KindWords.description(kind, keyword)));
	}

	/** "PartDefinition" becomes "Part Definition"; role kinds are named after their keyword. */
	private static String label(String metaclass, String kind) {
		if (TITLED.contains(kind)) return KindWords.title(kind, "");
		if (ROLE_KINDS.contains(kind) || kind.equals("message")) return Character.toUpperCase(kind.charAt(0)) + kind.substring(1).replace('-', ' ');
		String words = metaclass.replaceAll("(?<=[a-z])(?=[A-Z])", " ");
		return kind.startsWith("ref-") ? "Ref " + words : words;
	}

	/** 'keyword def' and 'keyword' usage of one kind. */
	private static void pair(String keyword, String stem, String group) {
		String kind = keyword.replace(' ', '-');
		add(kind + "-def", keyword + " def", stem + "Definition", group, "rect", ANY, keyword + " def {name};");
		add(kind, keyword, stem + "Usage", group, stem.equals("Port") ? "port" : "rounded", ANY,
				keyword + " {name};");
	}

	private static void relation(String kind, String keyword, String metaclass, String group, String template) {
		add(kind, keyword, metaclass, group, "edge", ANY, template);
	}

	private static void namespaces() {
		add("package", "package", "Package", "package", "package", ANY, "package {name} { }");
		add("library-package", "library package", "LibraryPackage", "package", "package", ANY,
				"library package {name} { }");
		relation("import", "import", "NamespaceImport", "package", "private import {target}::*;");
		relation("membership-import", "import", "MembershipImport", "package", "private import {target};");
		relation("alias", "alias", "Membership", "package", "alias {name} for {target};");
		add("comment", "comment", "Comment", "annotation", "note", ANY, "comment {name} /* comment */");
		add("doc", "doc", "Documentation", "annotation", "note", ANY, "doc {name} /* documentation */");
		add("rep", "rep", "TextualRepresentation", "annotation", "note", ANY,
				"rep {name} language \"text\" /* text */");
		relation("dependency", "dependency", "Dependency", "annotation", "dependency from {source} to {target};");
	}

	private static void structure() {
		pair("attribute", "Attribute", "structure");
		add("enum-def", "enum def", "EnumerationDefinition", "structure", "rect", ANY, "enum def {name};");
		add("enum", "enum", "EnumerationUsage", "structure", "rounded", ENUMERATIONS, "enum {name};");
		pair("occurrence", "Occurrence", "structure");
		add("event-occurrence", "event occurrence", "EventOccurrenceUsage", "structure", "rounded", ANY,
				"event occurrence {name};");
		pair("item", "Item", "structure");
		pair("part", "Part", "structure");
		pair("port", "Port", "structure");
		add("ref-part", "ref part", "PartUsage", "structure", "rounded", ANY, "ref part {name};");
		add("ref-item", "ref item", "ItemUsage", "structure", "rounded", ANY, "ref item {name};");
		add("reference", "ref", "ReferenceUsage", "structure", "rounded", ANY, "ref {name};");
		add("connection-def", "connection def", "ConnectionDefinition", "connection", "rect", ANY,
				"connection def {name};");
		relation("connection", "connection", "ConnectionUsage", "connection",
				"connection {name} connect {source} to {target};");
		add("interface-def", "interface def", "InterfaceDefinition", "connection", "rect", ANY,
				"interface def {name};");
		relation("interface", "interface", "InterfaceUsage", "connection",
				"interface {name} connect {source} to {target};");
		add("allocation-def", "allocation def", "AllocationDefinition", "connection", "rect", ANY,
				"allocation def {name};");
		relation("allocation", "allocation", "AllocationUsage", "connection",
				"allocation {name} allocate {source} to {target};");
		add("flow-def", "flow def", "FlowDefinition", "connection", "rect", ANY, "flow def {name};");
		relation("flow", "flow", "FlowUsage", "connection", "flow {name} from {source} to {target};");
		add("message", "message", "FlowUsage", "connection", "edge", OCCURRENCES,
				"message {name} from {source} to {target};");
		relation("succession-flow", "succession flow", "SuccessionFlowUsage", "connection",
				"succession flow {name} from {source} to {target};");
		relation("binding", "bind", "BindingConnectorAsUsage", "connection",
				"binding {name} bind {source} = {target};");
		relation("succession", "succession", "SuccessionAsUsage", "connection",
				"succession {name} first {source} then {target};");
	}

	private static void behavior() {
		pair("action", "Action", "behavior");
		pair("calc", "Calculation", "behavior");
		pair("constraint", "Constraint", "behavior");
		add("assert-constraint", "assert constraint", "AssertConstraintUsage", "behavior", "rounded", ANY,
				"assert constraint {name} { true }");
		add("perform", "perform action", "PerformActionUsage", "behavior", "rounded", ANY, "perform action {name};");
		node("fork", "ForkNode", "fork");
		node("join", "JoinNode", "join");
		node("decide", "DecisionNode", "decision");
		node("merge", "MergeNode", "merge");
		step("accept", "AcceptActionUsage", "accept", "action {name} accept $::Base::Anything;");
		step("send", "SendActionUsage", "send", "action {name} send null;");
		step("assign", "AssignmentActionUsage", "rounded", "action {name} assign {name} := null;");
		step("if", "IfActionUsage", "decision", "action {name} if true { }");
		step("while", "WhileLoopActionUsage", "rounded", "action {name} while false { }");
		step("for", "ForLoopActionUsage", "rounded", "action {name} for i in 1..2 { }");
		step("terminate", "TerminateActionUsage", "done", "action {name} terminate;");
	}

	private static void node(String keyword, String metaclass, String symbol) {
		add(keyword, keyword, metaclass, "behavior", symbol, ACTIONS, keyword + " {name};");
	}

	private static void step(String keyword, String metaclass, String symbol, String template) {
		add(keyword, keyword, metaclass, "behavior", symbol, ACTIONS, template);
	}

	private static void states() {
		pair("state", "State", "state");
		add("exhibit-state", "exhibit state", "ExhibitStateUsage", "state", "rounded", ANY, "exhibit state {name};");
		relation("transition", "transition", "TransitionUsage", "state",
				"transition {name} first {source} then {target};");
		add("entry-action", "entry action", "ActionUsage", "state", "start", STATES, "entry action {name};");
		add("do-action", "do action", "ActionUsage", "state", "rounded", STATES, "do action {name};");
		add("exit-action", "exit action", "ActionUsage", "state", "done", STATES, "exit action {name};");
	}

	private static void cases() {
		pair("case", "Case", "case");
		add("use-case-def", "use case def", "UseCaseDefinition", "case", "ellipse", ANY, "use case def {name};");
		add("use-case", "use case", "UseCaseUsage", "case", "ellipse", ANY, "use case {name};");
		add("include-use-case", "include use case", "IncludeUseCaseUsage", "case", "ellipse", CASES,
				"include use case {name};");
		add("subject", "subject", "ReferenceUsage", "case", "rounded", SUBJECT_OWNERS, "subject {name};");
		add("actor", "actor", "PartUsage", "case", "actor", SUBJECT_OWNERS, "actor {name};");
		add("objective", "objective", "RequirementUsage", "case", "rounded", CASES, "objective {name};");
		add("return", "return", "ReferenceUsage", "case", "rounded", RESULT_OWNERS, "return {name};");
		pair("analysis", "AnalysisCase", "analysis");
		pair("verification", "VerificationCase", "verification");
		relation("verify", "verify", "RequirementUsage", "verification", "verify {target};");
	}

	private static void requirements() {
		pair("requirement", "Requirement", "requirement");
		pair("concern", "Concern", "requirement");
		relation("satisfy", "satisfy", "SatisfyRequirementUsage", "requirement", "satisfy {source} by {target};");
		add("stakeholder", "stakeholder", "PartUsage", "requirement", "actor", STATEMENTS, "stakeholder {name};");
		add("assume-constraint", "assume constraint", "ConstraintUsage", "requirement", "rounded", STATEMENTS,
				"assume constraint {name} { true }");
		add("require-constraint", "require constraint", "ConstraintUsage", "requirement", "rounded", STATEMENTS,
				"require constraint {name} { true }");
		add("frame", "frame concern", "ConcernUsage", "requirement", "rounded", STATEMENTS, "frame concern {name};");
	}

	private static void viewsAndMetadata() {
		pair("view", "View", "view");
		pair("viewpoint", "Viewpoint", "view");
		pair("rendering", "Rendering", "view");
		add("render", "render rendering", "RenderingUsage", "view", "rounded", VIEWS, "render rendering {name};");
		relation("expose", "expose", "NamespaceExpose", "view", "expose {target}::*;");
		add("metadata-def", "metadata def", "MetadataDefinition", "metadata", "rect", ANY, "metadata def {name};");
		add("metadata", "metadata", "MetadataUsage", "metadata", "note", ANY,
				"metadata {name} : ModelingMetadata::StatusInfo;");
	}

	/** Added after the others, so that the order a reader is used to stays. */
	private static void further() {
		add("input", "in", "ReferenceUsage", "behavior", "port", PARAMETER_OWNERS, "in {name};");
		add("output", "out", "ReferenceUsage", "behavior", "port", PARAMETER_OWNERS, "out {name};");
		add("else-branch", "else", "TransitionUsage", "behavior", "edge", ACTIONS, "else {target};");
		add("filter", "filter", "ElementFilterMembership", "package", "note", FILTERED, "filter @{target};");
		add("membership-expose", "expose", "MembershipExpose", "view", "edge", VIEWS, "expose {target};");
		// Whatever is defined or used can be a variation, so it can own a variant; a package cannot.
		List<String> variations = KINDS.stream().filter(k -> k.language().equals("sysml"))
				.map(Kind::metaclass).filter(m -> m.endsWith("Definition") || m.endsWith("Usage")).distinct().toList();
		add("variant-ref", "variant", "ReferenceUsage", "structure", "rounded", variations, "variant {target};");
	}

	private static void kermlType(String keyword, String metaclass) {
		add("kerml-" + keyword.replace(' ', '-'), keyword, metaclass, "kerml", "rect", ANY, keyword + " {name};");
	}

	private static void kermlFeature(String keyword, String metaclass, String template) {
		add("kerml-" + keyword.replace(' ', '-'), keyword, metaclass, "kerml", "rounded", ANY, template);
	}

	private static void kerml() {
		kermlType("type", "Type");
		kermlType("classifier", "Classifier");
		kermlType("class", "Class");
		kermlType("struct", "Structure");
		kermlType("datatype", "DataType");
		kermlType("assoc", "Association");
		kermlType("assoc struct", "AssociationStructure");
		kermlType("behavior", "Behavior");
		kermlType("function", "Function");
		kermlType("predicate", "Predicate");
		kermlType("interaction", "Interaction");
		kermlType("metaclass", "Metaclass");
		kermlFeature("feature", "Feature", "feature {name};");
		kermlFeature("step", "Step", "step {name};");
		kermlFeature("expr", "Expression", "expr {name};");
		kermlFeature("bool", "BooleanExpression", "bool {name};");
		kermlFeature("inv", "Invariant", "inv {name} { true }");
		relation("kerml-connector", "connector", "Connector", "kerml", "connector {name} from {source} to {target};");
		relation("kerml-binding", "binding", "BindingConnector", "kerml",
				"binding {name} of {source} = {target};");
		relation("kerml-succession", "succession", "Succession", "kerml",
				"succession {name} first {source} then {target};");
		relation("kerml-flow", "flow", "Flow", "kerml", "flow {name} from {source} to {target};");
	}
}
