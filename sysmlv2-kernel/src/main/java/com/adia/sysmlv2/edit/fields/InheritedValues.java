package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.form.Inherited;
import com.adia.sysmlv2.model.Element;

/** The value a usage gives to what it inherits, written as a redefinition of it. */
final class InheritedValues implements FieldWriter {
	/** What a redefinition that only gives a value is written with. */
	private static final Set<String> BARE = Set.of("keyword", "role", "name", "redefines", "value", "body");

	@Override
	public Set<String> fields() {
		return Set.of(Inherited.FIELD);
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Inherited.Item item = Inherited.find(edit.workspace().resolver, edit.element, edit.field);
		if (item == null) throw edit.refuse("This element does not inherit that feature");
		if (item.isCondition()) throw edit.refuse("A condition is changed where it is written, in the definition");
		String value = edit.string();
		Element own = item.own();
		if (value.isEmpty()) return own == null || own.value == null ? List.of() : List.of(cleared(edit, own));
		if (own != null) return List.of(edit.of(own, "value", value).place(value));
		String name = edit.name(item.feature().name);
		String head = item.isSubject() ? "subject " + name : "attribute :>> " + name;
		return List.of(edit.addMember(edit.element, head + " = " + edit.expression(value) + ";", item.isSubject()));
	}

	/** The whole redefinition goes when it says nothing but the value. */
	private static Splice cleared(FieldEdit edit, Element own) {
		boolean bare = own.children.isEmpty() && own.types.isEmpty() && own.specializes.isEmpty()
				&& own.multiplicity == null && own.marks.stream().allMatch(m -> BARE.contains(m.clause()));
		return bare ? edit.removeMember(own) : edit.erase(own.value.start, own.value.end);
	}
}
