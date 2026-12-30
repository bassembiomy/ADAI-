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
		Token introducer = next();
		String metaclass = switch (introducer.text()) {
			case "fork" -> "ForkNode";
			case "join" -> "JoinNode";
			case "decide" -> "DecisionNode";
			default -> "MergeNode";
		};
		Element e = create(metaclass, owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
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
				acceptClause(e);
				usageBody(e);
			}
			case "send" -> {
				sendClause(e);
				usageBody(e);
			}
			case "assign" -> {
				assignmentClause(e);
				usageBody(e);
			}
			case "if" -> {
				int from = next().start();
				e.expression = expression();
				e.mark("condition", from, lastEnd());
				branches(e);
			}
			case "while", "loop" -> whileClause(e);
			case "for" -> forClause(e);
			default -> {
				expect(e, "terminate", "terminate");
				if (!at(";") && !at("{")) {
					int from = peek().start();
					e.extraExpressions.add(expression());
					e.mark("terminates", from, lastEnd());
				}
				usageBody(e);
			}
		}
		finishElement(e);
	}

	/** Reads from the 'accept' keyword on. */
	protected void acceptClause(Element e) {
		int from = expect("accept").start();
		if (atAny("when", "at", "after")) {
			int word = peek().start();
			String trigger = next().text();
			Element.End end = new Element.End("trigger");
			end.name = trigger;
			end.expr = expression();
			end.text = trigger + " " + file.text.substring(end.expr.start, end.expr.end);
			end.start = word;
			end.end = lastEnd();
			e.ends.add(end);
		} else {
			payloadParameter(e);
		}
		e.mark("accept", from, lastEnd());
		via(e);
	}

	private void via(Element e) {
		if (!at("via")) return;
		int from = next().start();
		e.extraExpressions.add(expression());
		e.mark("via", from, lastEnd());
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
		end.start = payload.start;
		end.end = payload.end;
		e.ends.add(end);
	}

	/** Reads from the 'send' keyword on. */
	private void sendClause(Element e) {
		int from = expect("send").start();
		e.mark("send", from, lastEnd());
		if (!atAny("via", "to", "{", ";")) {
			Element.End item = new Element.End("item");
			item.expr = expression();
			item.start = item.expr.start;
			item.end = lastEnd();
			e.ends.add(item);
			e.mark("sends", from, lastEnd());
		}
		via(e);
		if (at("to")) {
			int word = next().start();
			e.extraExpressions.add(expression());
			e.mark("to", word, lastEnd());
		}
	}

	/** Reads from the 'assign' keyword on. */
	private void assignmentClause(Element e) {
		int from = expect("assign").start();
		Element.End target = new Element.End("target");
		target.expr = expression();
		target.start = target.expr.start;
		target.end = lastEnd();
		e.ends.add(target);
		e.mark("assigned", from, lastEnd());
		int becomes = expect(":=").start();
		e.extraExpressions.add(expression());
		e.mark("newValue", becomes, lastEnd());
	}

	/** Then-branch and optional else-branch of an if action. */
	private void branches(Element e) {
		actionBodyParameter(e);
		if (!at("else")) return;
		int from = next().start();
		if (at("if")) actionNode(e, new Prefix(peek().start()), null);
		else actionBodyParameter(e);
		e.mark("else", from, lastEnd());
	}

	private void actionBodyParameter(Element owner) {
		Element body = create("ActionUsage", owner, new Prefix(peek().start()));
		if (accept(body, "action", "keyword")) usageDeclaration(body);
		block(body, this::member);
		finishElement(body);
	}

	private void whileClause(Element e) {
		if (at("while")) {
			int from = next().start();
			e.expression = expression();
			e.mark("condition", from, lastEnd());
		} else {
			expect(e, "loop", "loop");
		}
		actionBodyParameter(e);
		if (at("until")) {
			int from = next().start();
			e.extraExpressions.add(expression());
			expect(";");
			e.mark("until", from, lastEnd());
		}
	}

	private void forClause(Element e) {
		expect(e, "for", "for");
		Element variable = create("ReferenceUsage", e, new Prefix(peek().start()));
		usageDeclaration(variable);
		finishElement(variable);
		int from = expect("in").start();
		e.extraExpressions.add(expression());
		e.mark("in", from, lastEnd());
		actionBodyParameter(e);
	}

	/* ---- successions ---- */

	/** 'if g then x' is a guarded succession; 'if g { }' an if action. */
	private void conditional(Element owner, Prefix prefix) {
		int from = next().start();
		Expr guard = expression();
		Element.Mark written = new Element.Mark("guard", from, lastEnd());
		if (at("then") || at("do")) {
			guardedTransition(owner, prefix, guard).marks.add(written);
		} else {
			Element e = create("IfActionUsage", owner, prefix);
			e.mark("condition", written.start(), written.end());
			e.expression = guard;
			branches(e);
			finishElement(e);
		}
	}

	private Element guardedTransition(Element owner, Prefix prefix, Expr guard) {
		Element e = create("TransitionUsage", owner, prefix);
		previousEnd(e, previousNode(owner, e));
		guardEnd(e, guard);
		if (at("do")) effect(e);
		targetAndBody(e);
		return e;
	}

	private void elseBranch(Element owner, Prefix prefix) {
		Token introducer = next();
		Element e = create("TransitionUsage", owner, prefix);
		previousEnd(e, previousNode(owner, e));
		connectorEnd(e, "target");
		e.mark("else", introducer.start(), lastEnd());
		usageBody(e);
		finishElement(e);
	}

	private void targetTransition(Element owner, Prefix prefix) {
		Element e = create("TransitionUsage", owner, prefix);
		previousEnd(e, previousNode(owner, e));
		transitionClauses(e);
	}

	private void thenMember(Element owner, Prefix prefix) {
		int from = next().start();
		Element previous = previousNode(owner, null);
		Element e = create("SuccessionAsUsage", owner, prefix);
		previousEnd(e, previous);
		if (chainFollowedBy(";", "{", "[") || at("[")) {
			connectorEnd(e, "target");
			e.mark("then", from, lastEnd());
			usageBody(e);
			finishElement(e);
			return;
		}
		// The target is declared inline: the succession ends where the declaration starts.
		finishElement(e);
		e.mark("then", from, lastEnd());
		int first = owner.children.size();
		member(owner);
		if (owner.children.size() == first) throw error("expected the succession target");
		Element.End target = new Element.End("target");
		target.element = owner.children.get(first);
		e.ends.add(target);
	}

	private void firstMember(Element owner, Prefix prefix) {
		Token introducer = next();
		if (chainFollowedBy(";", "{")) {
			Element initial = create("Membership", owner, prefix);
			initial.role = "initial";
			initial.target = featureReference();
			initial.mark("first", introducer.start(), lastEnd());
			body(initial);
			finishElement(initial);
			return;
		}
		Element e = create("SuccessionAsUsage", owner, prefix);
		e.mark("first", introducer.start(), introducer.end());
		successionTail(e);
	}

	private void succession(Element owner, Prefix prefix) {
		Token introducer = next();
		if (at("flow")) {
			int end = next().end();
			Element flow = create("SuccessionFlowUsage", owner, prefix);
			flow.mark("keyword", introducer.start(), end);
			flowClause(flow);
			return;
		}
		Element e = create("SuccessionAsUsage", owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
		boolean declared = at("[") ? wordAfterMultiplicity("first")
				: !chainFollowedBy("then", "if", "::>", "references") || referenceThenFirst();
		if (declared) {
			usageDeclaration(e);
			expect(e, "first", "first");
		} else {
			accept(e, "first", "first");
		}
		successionTail(e);
	}

	/** 'name ::> x first ...': the name declares the succession; without 'first' it names the source end. */
	private boolean referenceThenFirst() {
		if (!atName() || !peek(1).is("::>") && !peek(1).is("references")) return false;
		int ahead = 3;
		while ((peek(ahead).is(".") || peek(ahead).is("::")) && isName(peek(ahead + 1))) ahead += 2;
		return peek(ahead).is("first");
	}

	/** Everything after 'first': source, optional guard, 'then', target. */
	private void successionTail(Element e) {
		connectorEnd(e, "source");
		if (at("if")) {
			int from = next().start();
			e.metaclass = "TransitionUsage";
			guardEnd(e, expression());
			e.mark("guard", from, lastEnd());
		}
		int then = expect("then").start();
		connectorEnd(e, "target");
		e.mark("then", then, lastEnd());
		usageBody(e);
		finishElement(e);
	}

	protected void flowClause(Element e) {
		if (chainFollowedBy("to")) {
			binaryEnds(e, "to");
		} else {
			usageDeclaration(e);
			valuePart(e);
			if (at("of")) {
				int from = next().start();
				payload(e);
				e.mark("of", from, lastEnd());
			}
			if (accept(e, "from", "from")) binaryEnds(e, "to");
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
		item.start = payload.start;
		item.end = payload.end;
		e.ends.add(item);
	}

	/* ---- transitions and state subactions ---- */

	private void transition(Element owner, Prefix prefix) {
		Token introducer = next();
		Element e = create("TransitionUsage", owner, prefix);
		e.mark("keyword", introducer.start(), introducer.end());
		if (declaresTransition()) {
			usageDeclaration(e);
			expect(e, "first", "first");
		} else {
			accept(e, "first", "first");
		}
		connectorEnd(e, "source");
		transitionClauses(e);
	}

	private boolean declaresTransition() {
		if (at("first")) return false;
		return at("<") || at(":") || (atName() && (peek(1).is("first") || peek(1).is(":") || peek(1).is("[")));
	}

	private void transitionClauses(Element e) {
		if (at("accept")) acceptClause(e);
		if (at("if")) {
			int from = next().start();
			guardEnd(e, expression());
			e.mark("guard", from, lastEnd());
		}
		if (at("do")) effect(e);
		targetAndBody(e);
	}

	private void guardEnd(Element e, Expr guard) {
		Element.End end = new Element.End("guard");
		end.expr = guard;
		end.text = file.text.substring(guard.start, guard.end);
		end.start = guard.start;
		end.end = guard.end;
		e.ends.add(end);
		e.expression = guard;
	}

	/** Reads from the 'do' keyword on. */
	private void effect(Element e) {
		int word = expect("do").start();
		Element.End end = new Element.End("effect");
		int from = peek().start();
		if (atAny("send", "accept", "assign")) {
			actionNodeWithoutBody(e);
			end.element = e.children.get(e.children.size() - 1);
		} else if (at("action")) {
			Element action = create("ActionUsage", e, new Prefix(peek().start()));
			keyword(action, "keyword");
			usageDeclaration(action);
			if (atAny("send", "accept", "assign")) actionNode(e, new Prefix(from), action);
			else if (at("{")) usageBody(action);
			finishElement(action);
			end.element = action;
		} else {
			Element action = create("PerformActionUsage", e, new Prefix(from));
			referenceTo(action);
			specializationPart(action);
			if (at("{")) usageBody(action);
			finishElement(action);
			end.element = action;
		}
		end.element.role = "effect";
		end.text = file.text.substring(from, lastEnd());
		end.start = from;
		end.end = lastEnd();
		e.mark("effect", word, lastEnd());
		e.ends.add(end);
	}

	/** A transition effect or state subaction written inline ends at the next clause, not at ';'. */
	private void actionNodeWithoutBody(Element owner) {
		String word = peek().text();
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
		int from = expect("then").start();
		connectorEnd(e, "target");
		e.mark("then", from, lastEnd());
		usageBody(e);
		finishElement(e);
	}

	private void stateSubaction(Element owner, Prefix prefix) {
		if (!isStateBody(owner)) throw error("entry, do and exit belong in a state body");
		prefix.role = modifier(prefix, "role");
		if (at(";") || at("then")) {
			Element empty = create("ActionUsage", owner, prefix);
			accept(empty, ";", "body");
			finishElement(empty);
		} else if (atAny("send", "accept", "assign")) {
			actionNode(owner, prefix, null);
		} else if (at("action")) {
			Token introducer = next();
			Element e = create("ActionUsage", owner, prefix);
			e.mark("keyword", introducer.start(), introducer.end());
			usageDeclaration(e);
			if (atAny("send", "accept", "assign")) actionNode(owner, prefix, e);
			else usageCompletion(e);
		} else {
			Element e = create("PerformActionUsage", owner, prefix);
			referenceTo(e);
			specializationPart(e);
			usageCompletion(e);
		}
	}
}
