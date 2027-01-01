package com.adia.sysmlv2.eval;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * A quantity that a library declares without a value, such as ISQ::power: it says what kind of thing a value is, and
 * is not itself a value of the model.
 */
public final class LibraryQuantity {
	private LibraryQuantity() {
	}

	public static boolean is(Resolver resolver, Element e) {
		if (!e.isLibrary || e.isDefinition() || !e.isFeature() || e.value != null || e.owner == null
				|| !e.owner.isNamespaceOnly()) return false;
		Element quantity = resolver.find("Quantities::TensorQuantityValue");
		return quantity != null && resolver.conforms(e, quantity);
	}

	public static String message(Element e) {
		Element top = e;
		while (top.owner != null && top.owner.owner != null) top = top.owner;
		// The parts of the ISQ are imported by 'ISQ', which is the name a model knows them by.
		String library = top.name.startsWith("ISQ") ? "ISQ" : top.name;
		return "'" + e.name + "' is the quantity of the library " + library + ", not a value of this model";
	}
}
