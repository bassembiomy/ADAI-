package com.adia.sysmlv2.eval;

import java.util.IdentityHashMap;
import java.util.Map;

import com.adia.sysmlv2.model.Element;

/** An occurrence of an element within an owning context, against which its features are read. */
public final class Instance {
	final Element element;
	final Instance parent;
	/** Feature names from the evaluation root, used to match overrides. */
	final String path;
	/** Values given from outside: parameters and subjects. */
	final Map<Element, Object> bound = new IdentityHashMap<>(1);

	Instance(Element element, Instance parent, String path) {
		this.element = element;
		this.parent = parent;
		this.path = path;
	}
}
