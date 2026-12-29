package com.adia.sysmlv2.form;

import java.util.List;

import com.adia.sysmlv2.model.Element;

/** Which field of its owner writes an element, if one does. */
final class PartOf {
	private PartOf() {
	}

	static String of(Element e) {
		Element owner = e.owner;
		if (owner == null || owner.owner == null) return null;
		if ("payload".equals(e.role)) return Facts.isFlow(owner) ? "payload" : "trigger";
		if ("effect".equals(e.role)) return "effect";
		if (("entry".equals(e.role) || "do".equals(e.role) || "exit".equals(e.role)) && Facts.isStateBody(owner)) return e.role;
		if ("crossing".equals(e.role)) return "crossMultiplicity";
		if (e == Facts.start(owner)) return "initialState";
		if (e.metaclass.equals("Documentation") && e == owner.children.stream()
				.filter(c -> c.metaclass.equals("Documentation")).findFirst().orElse(null)) return "doc";
		if (Facts.isKeyword(e)) return "keywords";
		if (e == Facts.loopVariable(owner)) return "loopVariable";
		List<Element> blocks = Facts.blocks(owner);
		int block = blocks.indexOf(e);
		if (block >= 0) {
			if (owner.metaclass.equals("ForLoopActionUsage")) return "loopOver";
			return block == 0 ? "condition" : "else";
		}
		if (Facts.hasRisk(owner) && e == Facts.statement(owner, "Risk")) return "risk";
		if (Facts.hasRisk(owner) && e == Facts.statement(owner, "VerificationMethod")) return "verificationMethod";
		if (Facts.isMetadata(owner) && e.value != null && e.name != null) return "feature:" + e.name;
		return null;
	}
}
