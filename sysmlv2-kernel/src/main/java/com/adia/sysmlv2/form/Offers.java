package com.adia.sysmlv2.form;

import java.util.List;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** What an element can own, with the reason where something is missing first. Still a stub (K5). */
final class Offers {
	private Offers() {
	}

	/** {@code owner} is null for the top level. */
	static List<Object> of(Workspace workspace, Element owner) {
		return List.of();
	}
}
