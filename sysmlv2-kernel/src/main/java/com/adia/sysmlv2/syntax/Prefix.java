package com.adia.sysmlv2.syntax;

import java.util.ArrayList;
import java.util.List;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** Everything written before a member's keyword. */
final class Prefix {
	int start;
	String visibility;
	String direction;
	String portionKind;
	String role;
	boolean isAbstract;
	boolean isVariation;
	boolean isReference;
	boolean isComposite;
	boolean isPortion;
	boolean isEnd;
	boolean isDerived;
	boolean isConstant;
	boolean isVariable;
	boolean isIndividual;
	/** True once any keyword or metadata prefix has been read. */
	boolean any;
	final List<Ref> metadata = new ArrayList<>(0);
	/** The keywords of the prefix, and for each '#X' the offset of its '#'. */
	final List<Element.Mark> marks = new ArrayList<>(0);
	final List<Integer> hashes = new ArrayList<>(0);

	Prefix(int start) {
		this.start = start;
	}

	void applyTo(Element e) {
		e.marks.addAll(marks);
		if (visibility != null) e.visibility = visibility;
		if (direction != null) e.direction = direction;
		if (portionKind != null) e.portionKind = portionKind;
		if (role != null) e.role = role;
		e.isAbstract |= isAbstract || isVariation;
		e.isVariation = isVariation;
		e.isReference |= isReference;
		e.isComposite |= isComposite;
		e.isPortion |= isPortion;
		e.isEnd |= isEnd;
		e.isDerived |= isDerived;
		e.isConstant |= isConstant;
		e.isVariable |= isVariable;
		e.isIndividual |= isIndividual;
	}
}
