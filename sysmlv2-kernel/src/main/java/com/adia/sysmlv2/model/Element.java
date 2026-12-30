package com.adia.sysmlv2.model;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** One model element. Fields mirror the Element shape of the kernel API. */
public final class Element {
	public String metaclass;
	public String declaredName;
	public String declaredShortName;
	/** Effective name: declared, or taken from the first redefined or referenced feature. */
	public String name;
	public Element owner;
	public final List<Element> children = new ArrayList<>(0);
	public SourceFile file;
	public int start;
	public int end;
	public int nameStart = -1;
	public int nameEnd = -1;
	public int shortNameStart = -1;
	public int shortNameEnd = -1;
	public int bodyStart = -1;
	public int bodyEnd = -1;

	public boolean isAbstract;
	public boolean isVariation;
	public boolean isReference;
	public boolean isComposite;
	public boolean isPortion;
	public boolean isEnd;
	public boolean isDerived;
	public boolean isConstant;
	public boolean isVariable;
	public boolean isIndividual;
	public boolean isOrdered;
	public boolean isNonunique;
	public boolean isSufficient;
	public boolean isNegated;
	public boolean isParallel;
	/** A library package declared 'standard', and a flow written as 'message'. */
	public boolean isStandard;
	public boolean isMessage;
	public String portionKind;
	public String direction;
	public String visibility = "public";
	public String role;

	public Multiplicity multiplicity;
	/** Range of the typing, specialization and subsetting part of the declaration. */
	public int typingStart = -1;
	public int typingEnd = -1;
	public final List<Ref> types = new ArrayList<>(0);
	public final List<Ref> specializes = new ArrayList<>(0);
	public final List<Ref> redefines = new ArrayList<>(0);
	public final List<Ref> references = new ArrayList<>(0);
	/** Other written references: crosses, chains, unions, disjoint from, about, and so on. */
	public final List<Ref> otherRefs = new ArrayList<>(0);
	/** Those of {@link #otherRefs} written as 'crosses' or '=>', and after 'about'. */
	public final List<Ref> crosses = new ArrayList<>(0);
	public final List<Ref> about = new ArrayList<>(0);
	public final List<Ref> chains = new ArrayList<>(0);
	public FeatureValue value;
	/** Result expression of a function-like body, filter condition or control expression. */
	public Expr expression;
	/** Further owned expressions that are not a result, such as send payloads or loop conditions. */
	public final List<Expr> extraExpressions = new ArrayList<>(0);
	public String body;
	public String language;
	public final List<End> ends = new ArrayList<>(0);

	/** Import and expose: the imported name; alias membership: the aliased element. */
	public Ref target;
	public boolean importAll;
	public boolean importNamespace;
	public boolean importRecursive;

	public boolean isLibrary;
	/** Set on a library unit whose published conversion factor is wrong. */
	public Double correctedFactor;
	public String id;
	public String qualifiedName;
	/** Owned members by declared name, short name and effective name. */
	public Map<String, List<Element>> index;
	public List<Element> imports;
	/**
	 * Where each written clause of the element stands, keyword included, in the order parsed. A writer
	 * finds its clause here instead of searching the text. Names: keyword, role, visibility, direction,
	 * derived, abstract, variation, variant, constant, reference, end, individual, portion, composite, var,
	 * assert, negated, standard, library, shortName, name, typedBy, specializes, redefines, references,
	 * crosses, multiplicity, ordered, nonunique, parallel, value, body, keywords ('#X'), importAll, target,
	 * namespace, recursive, filter, for, locale, about, language, text, connect ('connect', 'bind',
	 * 'allocate'), from, to, by, of, ends, first, then, accept, via, send, sends, assigned, newValue,
	 * terminate, terminates, condition, loop, until, in, else, guard, effect. 'keyword' is the kind keyword.
	 */
	public final List<Mark> marks = new ArrayList<>(0);

	/** A written clause and the text [start, end) it covers. */
	public record Mark(String clause, int start, int end) {
	}

	public Element(String metaclass) {
		this.metaclass = metaclass;
	}

	public void mark(String clause, int start, int end) {
		marks.add(new Mark(clause, start, end));
	}

	/** The first mark of a clause, or null when it is not written. */
	public Mark mark(String clause) {
		for (Mark mark : marks) {
			if (mark.clause.equals(clause)) return mark;
		}
		return null;
	}

	public void add(Element child) {
		child.owner = this;
		child.file = file;
		children.add(child);
	}

	/** True for an element of a used library: an ordinary element that may not be changed. */
	public boolean inUsedLibrary() {
		return file != null && file.isUsedLibrary();
	}

	public boolean isDefinition() {
		return metaclass.endsWith("Definition") || Metaclasses.isKermlType(metaclass);
	}

	public boolean isImport() {
		return metaclass.endsWith("Import") || metaclass.endsWith("Expose");
	}

	public boolean isNamespaceOnly() {
		return metaclass.equals("Package") || metaclass.equals("LibraryPackage") || metaclass.equals("Namespace");
	}

	/** True for elements that are features (usages and KerML features). */
	public boolean isFeature() {
		return Metaclasses.isFeature(metaclass);
	}

	public static final class Multiplicity {
		public Expr lower;
		public Expr upper;
		public String text;
		public int start;
		public int end;
	}

	public static final class FeatureValue {
		public String kind;
		/** 'default' was written, and the '=' or ':=' written with it or alone; either may be missing. */
		public boolean isDefault;
		public String operator;
		public Expr expr;
		public String text;
		public int start;
		public int end;
	}

	public static final class End {
		public String role;
		public Ref ref;
		public Expr expr;
		/** Set when the end is an element of its own, such as a succession target declared inline. */
		public Element element;
		public String text;
		/** An end declaration with its own name, as in connect x ::> a.b. */
		public String name;
		public Multiplicity multiplicity;
		/** The written end with its multiplicity and name; -1 when nothing of it is written here. */
		public int start = -1;
		public int end = -1;

		public End(String role) {
			this.role = role;
		}
	}
}
