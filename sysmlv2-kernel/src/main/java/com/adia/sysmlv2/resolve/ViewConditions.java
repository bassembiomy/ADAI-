package com.adia.sysmlv2.resolve;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.Deadline;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;

/** What the conditions of a view leave of one 'expose': its brackets and the view's 'filter' members. */
public final class ViewConditions {
	/** The reached elements that a condition fails, and the texts of the conditions left open. */
	public record Result(List<Element> hidden, List<String> undecided) {
	}

	/** A condition with the element that states it, which is where its names are read. */
	private record Condition(Expr expr, Element scope) {
	}

	private ViewConditions() {
	}

	public static Result of(Resolver resolver, Element expose) {
		List<Element> hidden = new ArrayList<>();
		Set<String> undecided = new LinkedHashSet<>();
		List<Condition> conditions = conditions(resolver, expose);
		if (conditions.isEmpty()) return new Result(hidden, List.of());
		for (Element candidate : reached(expose)) {
			Deadline.check();
			List<String> open = new ArrayList<>(0);
			boolean fails = false;
			for (Condition c : conditions) {
				Boolean result = Filters.test(resolver, c.expr(), c.scope(), candidate);
				if (result == null) open.add(c.scope().file.text.substring(c.expr().start, c.expr().end));
				else if (!result) fails = true;
			}
			if (fails) hidden.add(candidate);
			else undecided.addAll(open);
		}
		return new Result(hidden, List.copyOf(undecided));
	}

	private static List<Condition> conditions(Resolver resolver, Element expose) {
		List<Condition> result = new ArrayList<>(0);
		for (Expr x : expose.extraExpressions) result.add(new Condition(x, expose));
		for (Element view : resolver.closure(expose.owner)) {
			for (Element member : view.children) {
				if (member.metaclass.equals("ElementFilterMembership") && member.expression != null) {
					result.add(new Condition(member.expression, member));
				}
			}
		}
		return result;
	}

	/** The target of a membership expose, its members for '::*', everything below it for '::**'. */
	private static List<Element> reached(Element expose) {
		List<Element> result = new ArrayList<>();
		Element target = expose.target == null ? null : expose.target.target;
		if (target == null) return result;
		if (!expose.importNamespace && !target.isLibrary) result.add(target);
		if (expose.importNamespace || expose.importRecursive) {
			members(target, expose.owner, expose.importRecursive, result);
		}
		return result;
	}

	private static void members(Element namespace, Element view, boolean deep, List<Element> into) {
		for (Element child : namespace.children) {
			if (child.isLibrary || child == view || child.isImport()) continue;
			into.add(child);
			if (deep) members(child, view, true, into);
		}
	}
}
