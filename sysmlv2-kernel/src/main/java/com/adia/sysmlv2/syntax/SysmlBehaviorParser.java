package com.adia.sysmlv2.syntax;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.SourceFile;

/** Action and state notation: control nodes, action nodes, successions and transitions. */
abstract class SysmlBehaviorParser extends SysmlDeclarationParser {
	SysmlBehaviorParser(SourceFile file, List<Diagnostic> diagnostics) {
		super(file, diagnostics);
	}

	protected static boolean isStateBody(Element owner) {
		return owner.metaclass.equals("StateDefinition") || owner.metaclass.equals("StateUsage")
				|| owner.metaclass.equals("ExhibitStateUsage");
	}

	/** Parses a member that starts with a behavior keyword; returns false if none does. */
	protected boolean behaviorMember(Element owner, Prefix prefix) {
		if (atAny("fork", "join", "decide", "merge")) controlNode(owner, prefix);
		else if (at("accept") && isStateBody(owner)) targetTransition(owner, prefix);
		else if (atAny("accept", "send", "assign", "while", "loop", "for", "terminate")) actionNode(owner, prefix, null);
		else if (at("if")) conditional(owner, prefix);
		else if (at("else")) elseBranch(owner, prefix);
		else if (at("then")) thenMember(owner, prefix);
		else if (at("first")) firstMember(owner, prefix);
		else if (at("succession")) succession(owner, prefix);
		else if (at("transition")) transition(owner, prefix);
		else if (atAny("entry", "do", "exit")) stateSubaction(owner, prefix);
		else return false;
		return true;
	}

	/* ---- control and action nodes ---- */

	private void controlNode(Element owner, Prefix prefix) {
		String metaclass = switch (next().text()) {
			case "fork" -> "ForkNode";
			case "join" -> "JoinNode";
			case "decide" -> "DecisionNode";
			default -> "MergeNode";
		};
		Element e = create(metaclass, owner, prefix);
		usageDeclaration(e);
		body(e);
		finishElement(e);
	}

	/**
	 * accept, send, assign, if, while, loop, for and terminate, optionally preceded by
	 * 'action name' which the caller has already read into {@code declared}.
	 */
	protected void actionNode(Element owner, Prefix prefix, Element declared) {
		String word = peek().text();
		String metaclass = switch (word) {
			case "accept" -> "AcceptActionUsage";
			case "send" -> "SendActionUsage";
			case "assign" -> "AssignmentActionUsage";
			case "if" -> "IfActionUsage";
			case "while", "loop" -> "WhileLoopActionUsage";
			case "for" -> "ForLoopActionUsage";
			default -> "TerminateActionUsage";
		};
		Element e = declared == null ? create(metaclass, owner, prefix) : declared;
		e.metaclass = metaclass;
		switch (word) {
			case "accept" -> {
				next();
				acceptClause(e);
				usageBody(e);
			}
			case "send" -> {
				next();
				sendClause(e);
				usageBody(e);
			}
			case "assign" -> {
				next();
				assignmentClause(e);
				usageBody(e);
			}
			case "if" -> {
				next();
				e.expression = expression();
				branches(e);
			}
			case "while", "loop" -> whileClause(e);
			case "for" -> forClause(e);
			default -> {
				expect("terminate");
				if (!at(";") && !at("{")) e.extraExpressions.add(expression());
				usageBody(e);
			}
		}
		finishElement(e);
	}

	protected void acceptClause(Element e) {
		if (atAny("when", "at", "after")) {
			String trigger = next().text();
			Element.End end = new Element.End("trigger");
			end.name = trigger;
			end.expr = expression();
			end.text = trigger + " " + file.text.substring(end.expr.start, end.expr.end);
			e.ends.add(end);
		} else {
			payloadParameter(e);
		}
		if (accept("via")) e.extraExpressions.add(expression());
	}

	private void payloadParameter(Element e) {
		Element payload = create("ReferenceUsage", e, new Prefix(peek().start()));
		payload.direction = "inout";
		payload.role = "payload";
		if (at("<") || (atName() && (peek(1).is(":") || peek(1).is(":>") || peek(1).is("[") || peek(1).is("="))
				|| at(":") || at(":>>") || at(":>"))) {
			usageDeclaration(payload);
			valuePart(payload);
		} else {
			payload.types.add(typeReference());
			if (at("[")) payload.multiplicity = multiplicity();
		}
		finishElement(payload);
		Element.End end = new Element.End("trigger");
		end.element = payload;
		end.text = file.text.substring(payload.start, payload.end);
		e.ends.add(end);
	}

	private void sendClause(Element e) {
		if (!atAny("via", "to", "{", ";")) {
			Element.End item = new Element.End("item");
			item.expr = expression();
			e.ends.add(item);
		}
		if (accept("via")) e.extraExpressions.add(expression());
		if (accept("to")) e.extraExpressions.add(expression());
	}

	private void assignmentClause(Element e) {
		Element.End target = new Element.End("target");
		target.expr = expression();
		e.ends.add(target);
		expect(":=");
		e.extraExpressions.add(expression());
	}

	/** Then-branch and optional else-branch of an if action. */
	private void branches(Element e) {
		actionBodyParameter(e);
		if (!accept("else")) return;
		if (at("if")) actionNode(e, new Prefix(peek().start()), null);
		else actionBodyParameter(e);
	}

	private void actionBodyParameter(Element owner) {
		Element body = create("ActionUsage", owner, new Prefix(peek().start()));
		if (accept("action")) usageDeclaration(body);
		block(body, this::member);
		finishElement(body);
	}

	private void whileClause(Element e) {
		if (accept("while")) {
			e.expression = expression();
		} else {
			expect("loop");
		}
		actionBodyParameter(e);
		if (accept("until")) {
			e.extraExpressions.add(expression());
			expect(";");
		}
	}

	private void forClause(Element e) {
		expect("for");
		Element variable = create("ReferenceUsage", e, new Prefix(peek().start()));
		usageDeclaration(variable);
		finishElement(variable);
		expect("in");
		e.extraExpressions.add(expression());
		actionBodyParameter(e);
	}

	/* ---- successions ---- */

	/** 'if g then x' is a guarded succession; 'if g { }' an if action. */
	private void conditional(Element owner, Prefix prefix) {
		next();
		Expr guard = expression();
		if (at("then") || at("do")) {
			guardedTransition(owner, prefix, guard);
		} else {
			Element e = create("IfActionUsage", owner, prefix);
			e.expression = guard;
			branches(e);
			finishElement(e);
		}
	}

	private void guardedTransition(Element owner, Prefix prefix, Expr guard) {
		Element e = create("TransitionUsage", owner, prefix);
		previousEnd(e, previousNode(owner, e));
		guardEnd(e, guard);
		if (accept("do")) effect(e);
		targetAndBody(e);
	}

	private void elseBranch(Element owner, Prefix prefix) {
		next();
		Element e = create("TransitionUsage", owner, prefix);
		previousEnd(e, previousNode(owner, e));
		connectorEnd(e, "target");
		usageBody(e);
		finishElement(e);
	}

	private void targetTransition(Element owner, Prefix prefix) {
		Element e = create("TransitionUsage", owner, prefix);
		previousEnd(e, previousNode(owner, e));
		transitionClauses(e);
	}

	private void thenMember(Element owner, Prefix prefix) {
		next();
		Element previous = previousNode(owner, null);
		Element e = create("SuccessionAsUsage", owner, prefix);
		previousEnd(e, previous);
		if (chainFollowedBy(";", "{", "[") || at("[")) {
			connectorEnd(e, "target");
			usageBody(e);
			finishElement(e);
			return;
		}
		// The target is declared inline: the succession ends where the declaration starts.
		finishElement(e);
		int first = owner.children.size();
		member(owner);
		if (owner.children.size() == first) throw error("expected the succession target");
		Element.End target = new Element.End("target");
		target.element = owner.children.get(first);
		e.ends.add(target);
	}

	private void firstMember(Element owner, Prefix prefix) {
		next();
		if (chainFollowedBy(";", "{")) {
			Element initial = create("Membership", owner, prefix);
			initial.role = "initial";
			initial.target = featureReference();
			body(initial);
			finishElement(initial);
			return;
		}
		Element e = create("SuccessionAsUsage", owner, prefix);
		successionTail(e);
	}

	private void succession(Element owner, Prefix prefix) {
		next();
		if (accept("flow")) {
			Element flow = create("SuccessionFlowUsage", owner, prefix);
			flowClause(flow);
			return;
		}
		Element e = create("SuccessionAsUsage", owner, prefix);
		boolean declared = at("[") ? wordAfterMultiplicity("first")
				: !chainFollowedBy("then", "if", "::>", "references");
		if (declared) {
			usageDeclaration(e);
			expect("first");
		} else {
			accept("first");
		}
		successionTail(e);
	}

	/** Everything after 'first': source, optional guard, 'then', target. */
	private void successionTail(Element e) {
		connectorEnd(e, "source");
		if (accept("if")) {
			e.metaclass = "TransitionUsage";
			guardEnd(e, expression());
		}
		expect("then");
		connectorEnd(e, "target");
		usageBody(e);
		finishElement(e);
	}

	protected void flowClause(Element e) {
		if (chainFollowedBy("to")) {
			binaryEnds(e, "to");
		} else {
			usageDeclaration(e);
			valuePart(e);
			if (accept("of")) payload(e);
			if (accept("from")) binaryEnds(e, "to");
		}
		usageBody(e);
		finishElement(e);
	}

	private void payload(Element e) {
		Element.Multiplicity multiplicity = at("[") ? multiplicity() : null;
		Element payload = create("ReferenceUsage", e, new Prefix(peek().start()));
		payload.role = "payload";
		payload.multiplicity = multiplicity;
		if (atName() && (peek(1).is(":") || peek(1).is(":>") || peek(1).is("="))) {
			usageDeclaration(payload);
			valuePart(payload);
		} else {
			payload.types.add(typeReference());
			if (at("[")) payload.multiplicity = multiplicity();
		}
		finishElement(payload);
		Element.End item = new Element.End("item");
		item.element = payload;
		item.text = file.text.substring(payload.start, payload.end);
		e.ends.add(item);
	}

	/* ---- transitions and state subactions ---- */

	private void transition(Element owner, Prefix prefix) {
		next();
		Element e = create("TransitionUsage", owner, prefix);
		if (declaresTransition()) {
			usageDeclaration(e);
			expect("first");
		} else {
			accept("first");
		}
		connectorEnd(e, "source");
		transitionClauses(e);
	}

	private boolean declaresTransition() {
		if (at("first")) return false;
		return at("<") || at(":") || (atName() && (peek(1).is("first") || peek(1).is(":") || peek(1).is("[")));
	}

	private void transitionClauses(Element e) {
		if (accept("accept")) acceptClause(e);
		if (accept("if")) guardEnd(e, expression());
		if (accept("do")) effect(e);
		targetAndBody(e);
	}

	private void guardEnd(Element e, Expr guard) {
		Element.End end = new Element.End("guard");
		end.expr = guard;
		end.text = file.text.substring(guard.start, guard.end);
		e.ends.add(end);
		e.expression = guard;
	}

	private void effect(Element e) {
		Element.End end = new Element.End("effect");
		int from = peek().start();
		if (atAny("send", "accept", "assign")) {
			actionNodeWithoutBody(e);
			end.element = e.children.get(e.children.size() - 1);
		} else if (at("action")) {
			Element action = create("ActionUsage", e, new Prefix(peek().start()));
			next();
			usageDeclaration(action);
			if (atAny("send", "accept", "assign")) actionNode(e, new Prefix(from), action);
			else if (at("{")) usageBody(action);
			finishElement(action);
			end.element = action;
		} else {
			Element action = create("PerformActionUsage", e, new Prefix(from));
			action.references.add(featureReference());
			specializationPart(action);
			if (at("{")) usageBody(action);
			finishElement(action);
			end.element = action;
		}
		end.element.role = "effect";
		end.text = file.text.substring(from, lastEnd());
		e.ends.add(end);
	}

	/** A transition effect or state subaction written inline ends at the next clause, not at ';'. */
	private void actionNodeWithoutBody(Element owner) {
		String word = next().text();
		Element e = create(switch (word) {
			case "send" -> "SendActionUsage";
			case "accept" -> "AcceptActionUsage";
			default -> "AssignmentActionUsage";
		}, owner, new Prefix(peek().start()));
		switch (word) {
			case "send" -> sendClause(e);
			case "accept" -> acceptClause(e);
			default -> assignmentClause(e);
		}
		if (at("{")) usageBody(e);
		finishElement(e);
	}

	private void targetAndBody(Element e) {
		expect("then");
		connectorEnd(e, "target");
		usageBody(e);
		finishElement(e);
	}

	private void stateSubaction(Element owner, Prefix prefix) {
		if (!isStateBody(owner)) throw error("entry, do and exit belong in a state body");
		prefix.role = next().text();
		if (at(";") || at("then")) {
			Element empty = create("ActionUsage", owner, prefix);
			accept(";");
			finishElement(empty);
		} else if (atAny("send", "accept", "assign")) {
			actionNode(owner, prefix, null);
		} else if (at("action")) {
			next();
			Element e = create("ActionUsage", owner, prefix);
			usageDeclaration(e);
			if (atAny("send", "accept", "assign")) actionNode(owner, prefix, e);
			else usageCompletion(e);
		} else {
			Element e = create("PerformActionUsage", owner, prefix);
			e.references.add(featureReference());
			specializationPart(e);
			usageCompletion(e);
		}
	}
}
