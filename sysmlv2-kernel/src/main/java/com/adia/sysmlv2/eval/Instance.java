package com.adia.sysmlv2.eval;

import java.util.IdentityHashMap;
import java.util.Map;

import com.adia.sysmlv2.model.Element;

/** An occurrence of an element within an owning context, against which its features are read. */
public final class Instance {
	final Element element;
	final Instance parent;
	/** The feature this occurrence is, when a chosen variant says what it consists of. */
	Element identity;
	/** Feature names from the evaluation root, used to match overrides. */
	final String path;
	/** Values given from outside: parameters and subjects. */
	final Map<Element, Object> bound = new IdentityHashMap<>(1);

	/**
	 * True for a value or reference feature that was never set. It can be navigated, since its own
	 * features may state values, but it is not itself a value.
	 */
	final boolean unset;

	Instance(Element element, Instance parent, String path) {
		this(element, parent, path, false);
	}

	Instance(Element element, Instance parent, String path, boolean unset) {
		this.unset = unset;
		this.element = element;
		this.identity = element;
		this.parent = parent;
		this.path = path;
	}
}
