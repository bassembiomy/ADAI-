package com.adia.sysmlv2.syntax;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;

/** Recursive descent parser for the KerML textual notation. */
public final class KermlParser extends NamespaceParser {
	private static final Map<String, String> TYPES = Map.ofEntries(Map.entry("type", "Type"),
			Map.entry("classifier", "Classifier"), Map.entry("class", "Class"), Map.entry("struct", "Structure"),
			Map.entry("datatype", "DataType"), Map.entry("assoc", "Association"), Map.entry("behavior", "Behavior"),
			Map.entry("function", "Function"), Map.entry("predicate", "Predicate"),
			Map.entry("interaction", "Interaction"), Map.entry("metaclass", "Metaclass"));

	private static final Map<String, String> FEATURES = Map.of("feature", "Feature", "step", "Step", "expr",
			"Expression", "bool", "BooleanExpression", "inv", "Invariant", "connector", "Connector", "binding",
			"BindingConnector", "succession", "Succession", "flow", "Flow");

	/** Standalone relationship declarations: keyword to metaclass, and the operator between its two ends. */
	private static final Map<String, String[]> RELATIONSHIPS = Map.of("subtype", new String[] { "Specialization",
			":>", "specializes" }, "subclassifier", new String[] { "Subclassification", ":>", "specializes" },
			"typing", new String[] { "FeatureTyping", ":", "typed" }, "subset", new String[] { "Subsetting", ":>",
					"subsets" }, "redefinition", new String[] { "Redefinition", ":>>", "redefines" },
			"conjugate", new String[] { "Conjugation", "~", "conjugates" }, "disjoint", new String[] {
					"Disjoining", null, "from" }, "inverse", new String[] { "FeatureInverting", null, "of" });

	public KermlParser(SourceFile file, List<Diagnostic> diagnostics) {
		super(file, Keywords.KERML, diagnostics);
	}

	@Override
	protected void member(Element owner) {
		Prefix prefix = new Prefix(peek().start());
		visibility(prefix);
		prefixMetadata(prefix);
		if (sharedMember(owner, prefix) || relationship(owner, prefix) || namespaceMember(owner, prefix)) return;
		modifiers(prefix);
		keywordMember(owner, prefix);
	}

	private boolean namespaceMember(Element owner, Prefix prefix) {
		if (at("namespace")) {
			next();
			Element e = create("Namespace", owner, prefix);
			identification(e);
			body(e);
			finishElement(e);
		} else if (at("metadata") || at("@")) {
			metadataUsage(owner, prefix, "MetadataFeature");
		} else if (at("multiplicity")) {
			multiplicityMember(owner, prefix);
		} else {
			return false;
		}
		return true;
	}

	private void multiplicityMember(Element owner, Prefix prefix) {
		next();
		Element e = create("Multiplicity", owner, prefix);
		identification(e);
		if (at("[")) {
			e.metaclass = "MultiplicityRange";
			e.multiplicity = multiplicity();
		} else {
			if (!accept(":>") && !accept("subsets")) throw error("expected a multiplicity range or subsetting");
			referenceList(e.specializes);
		}
		body(e);
		finishElement(e);
	}

	private boolean relationship(Element owner, Prefix prefix) {
		Token first = peek();
		String word = first.text();
		boolean introduced = word.equals("specialization") || word.equals("conjugation") || word.equals("disjoining")
				|| word.equals("inverting") || word.equals("featuring");
		if (!introduced && !RELATIONSHIPS.containsKey(word)) return false;
		if (first.kind() != Token.Kind.NAME) return false;
		Element e = create("Relationship", owner, prefix);
		if (introduced) {
			next();
			if (word.equals("featuring")) {
				featuring(e);
				return true;
			}
			identification(e);
			word = peek().text();
			if (!RELATIONSHIPS.containsKey(word)) throw error("expected a relationship keyword");
		}
		String[] shape = RELATIONSHIPS.get(word);
		next();
		e.metaclass = shape[0];
		addEnd(e, "source", featureReference());
		if (!(shape[1] != null && accept(shape[1])) && !accept(shape[2])) {
			throw error("expected '" + shape[2] + "'");
		}
		addEnd(e, "target", featureReference());
		body(e);
		finishElement(e);
		return true;
	}

	private void featuring(Element e) {
		e.metaclass = "TypeFeaturing";
		if (at("<") || (atName() && (peek(1).is("of") || peek(1).is("<")))) {
			identification(e);
			expect("of");
		} else {
			accept("of");
		}
		addEnd(e, "source", featureReference());
		expect("by");
		addEnd(e, "target", qualifiedName());
		body(e);
		finishElement(e);
	}

	private static int modifierRank(String word) {
		return switch (word) {
			case "in", "out", "inout" -> 1;
			case "derived" -> 2;
			case "abstract" -> 3;
			case "composite", "portion" -> 4;
			case "var", "const" -> 5;
			default -> 0;
		};
	}

	private void modifiers(Prefix prefix) {
		int rank = 0;
		while (true) {
			rank = checkOrder(rank, modifierRank(peek().text()));
			if (at("member")) {
				prefix.role = modifier(prefix, "role");
			} else if (atAny("in", "out", "inout")) {
				prefix.direction = modifier(prefix, "direction");
			} else if (at("derived")) {
				prefix.isDerived = flag(prefix, "derived");
			} else if (at("abstract")) {
				prefix.isAbstract = flag(prefix, "abstract");
			} else if (at("composite")) {
				prefix.isComposite = flag(prefix, "composite");
			} else if (at("portion")) {
				prefix.isPortion = flag(prefix, "portion");
			} else if (at("var")) {
				prefix.isVariable = flag(prefix, "var");
			} else if (at("const")) {
				prefix.isConstant = flag(prefix, "constant");
			} else if (at("end")) {
				prefix.isEnd = flag(prefix, "end");
			} else if (at("#") && !peek(1).is("(")) {
				prefixMetadata(prefix);
			} else {
				return;
			}
			prefix.any = true;
		}
	}

	private boolean flag(Prefix prefix, String clause) {
		modifier(prefix, clause);
		return true;
	}

	private void keywordMember(Element owner, Prefix prefix) {
		if (at("return")) {
			modifier(prefix, "role");
			prefix.role = "return";
			prefix.direction = "out";
			prefix.any = true;
		}
		String word = peek().kind() == Token.Kind.NAME ? peek().text() : "";
		if (TYPES.containsKey(word)) {
			type(owner, prefix, TYPES.get(word));
		} else if (FEATURES.containsKey(word)) {
			keywordFeature(owner, prefix, word);
		} else if (at("metadata")) {
			metadataUsage(owner, prefix, "MetadataFeature");
		} else if (prefix.isEnd) {
			Element e = create("Feature", owner, prefix);
			endDeclaration(e, prefix);
		} else if (atName() || at("<") || atSpecialization() || prefix.any) {
			feature(create("Feature", owner, prefix));
		} else {
			throw error("expected a member");
		}
	}

	/** An end may declare a crossing feature before the keyword of the end feature itself. */
	private void endDeclaration(Element e, Prefix prefix) {
		boolean all = accept("all");
		e.isSufficient = all;
		identification(e);
		specializationPart(e);
		String word = peek().text();
		if (peek().kind() == Token.Kind.NAME && FEATURES.containsKey(word)) {
			e.role = "crossing";
			finishElement(e);
			Element owner = e.owner;
			keywordFeature(owner, prefix, word);
			adoptCrossing(owner, e);
		} else {
			featureRest(e);
		}
	}

	private void type(Element owner, Prefix prefix, String metaclass) {
		Token word = next();
		int end = word.end();
		if (word.is("assoc") && at("struct")) {
			end = next().end();
			metaclass = "AssociationStructure";
		}
		Element e = create(metaclass, owner, prefix);
		e.mark("keyword", word.start(), end);
		e.isSufficient = accept("all");
		identification(e);
		if (at("[")) e.multiplicity = multiplicity();
		while (true) {
			if (accept(":>") || accept("specializes")) referenceList(e.specializes);
			else if (accept("~") || accept("conjugates")) e.otherRefs.add(featureReference());
			else if (!typeRelationshipPart(e)) break;
		}
		boolean functional = metaclass.equals("Function") || metaclass.equals("Predicate");
		body(e, functional ? this::resultOrMember : this::member);
		finishElement(e);
	}

	private boolean typeRelationshipPart(Element e) {
		if (accept("disjoint")) expect("from");
		else if (!accept("unions") && !accept("intersects") && !accept("differences")) return false;
		referenceList(e.otherRefs);
		return true;
	}

	private void feature(Element e) {
		e.isSufficient = accept("all");
		identification(e);
		featureRest(e);
	}

	private void featureRest(Element e) {
		featureRelationships(e);
		valuePart(e);
		body(e, isFunctional(e.metaclass) ? this::resultOrMember : this::member);
		finishElement(e);
	}

	private static boolean isFunctional(String metaclass) {
		return metaclass.equals("Expression") || metaclass.equals("BooleanExpression")
				|| metaclass.equals("Invariant");
	}

	private void featureRelationships(Element e) {
		while (true) {
			int from = peek().start();
			if (specializationClause(e)) {
				if (e.typingStart < 0) e.typingStart = from;
				e.typingEnd = lastEnd();
			} else if (accept("chains")) {
				e.chains.add(featureReference());
			} else if (accept("inverse")) {
				expect("of");
				e.otherRefs.add(featureReference());
			} else if (accept("featured")) {
				expect("by");
				referenceList(e.otherRefs);
			} else if (accept("conjugates") || accept("~")) {
				e.otherRefs.add(featureReference());
			} else if (!typeRelationshipPart(e)) {
				return;
			}
		}
	}

	private void keywordFeature(Element owner, Prefix prefix, String word) {
		Token introducer = next();
		int end = introducer.end();
		String metaclass = FEATURES.get(word);
		if (word.equals("succession") && at("flow")) {
			end = next().end();
			metaclass = "SuccessionFlow";
		}
		Element e = create(metaclass, owner, prefix);
		e.mark("keyword", introducer.start(), end);
		if (word.equals("inv")) {
			if (accept("false")) e.isNegated = true;
			else accept("true");
		}
		switch (metaclass) {
			case "Connector" -> connector(e);
			case "BindingConnector" -> binding(e);
			case "Succession" -> succession(e);
			case "Flow", "SuccessionFlow" -> flow(e);
			default -> feature(e);
		}
	}

	/* ---- connectors ---- */

	private void declaration(Element e) {
		e.isSufficient = accept("all");
		identification(e);
		featureRelationships(e);
	}

	private boolean startsEnd(String... followers) {
		if (at("[")) return true;
		if (!atReference()) return false;
		int ahead = 1;
		while ((peek(ahead).is(".") || peek(ahead).is("::")) && isName(peek(ahead + 1))) ahead += 2;
		for (String follower : followers) {
			if (peek(ahead).is(follower)) return true;
		}
		return false;
	}

	private void end(Element e, String role) {
		int from = peek().start();
		Element.Multiplicity multiplicity = at("[") ? multiplicity() : null;
		String name = null;
		if (atName() && (peek(1).is("::>") || peek(1).is("references"))) {
			name = nameOf(next());
			next();
		}
		Element.End end = addEnd(e, role, featureReference());
		end.name = name;
		end.multiplicity = at("[") && multiplicity == null ? multiplicity() : multiplicity;
		end.start = from;
		end.end = lastEnd();
	}

	private void connector(Element e) {
		if (!startsEnd("to", "::>", "references")) declaration(e);
		valuePart(e);
		if (accept("(")) {
			do end(e, "end");
			while (accept(","));
			expect(")");
		} else if (accept("from") || startsEnd("to", "::>", "references")) {
			e.isSufficient |= accept("all");
			end(e, "source");
			expect("to");
			end(e, "target");
		}
		body(e);
		finishElement(e);
	}

	private void binding(Element e) {
		boolean ends = startsEnd("=", "::>", "references");
		if (!ends) {
			declaration(e);
			ends = accept("of") || at("[") || atReference();
		}
		if (ends) {
			end(e, "source");
			expect("=");
			end(e, "target");
		}
		body(e);
		finishElement(e);
	}

	private void succession(Element e) {
		boolean ends = at("[") ? !wordAfterMultiplicity("first") : startsEnd("then", "::>", "references");
		if (!ends) {
			declaration(e);
			ends = accept("first") || startsEnd("then", "::>", "references");
		}
		if (ends) {
			end(e, "source");
			expect("then");
			end(e, "target");
		}
		body(e);
		finishElement(e);
	}

	private void flow(Element e) {
		if (startsEnd("to")) {
			flowEnds(e);
		} else {
			declaration(e);
			valuePart(e);
			if (accept("of")) payload(e);
			if (accept("from")) flowEnds(e);
		}
		body(e);
		finishElement(e);
	}

	private void flowEnds(Element e) {
		end(e, "source");
		expect("to");
		end(e, "target");
	}

	private void payload(Element e) {
		Element.Multiplicity multiplicity = at("[") ? multiplicity() : null;
		Element payload = create("PayloadFeature", e, new Prefix(peek().start()));
		payload.multiplicity = multiplicity;
		if (atName() && (peek(1).is(":") || peek(1).is(":>"))) {
			identification(payload);
			specializationPart(payload);
		} else {
			Ref type = qualifiedName();
			payload.types.add(type);
			if (at("[")) payload.multiplicity = multiplicity();
		}
		finishElement(payload);
	}
}
