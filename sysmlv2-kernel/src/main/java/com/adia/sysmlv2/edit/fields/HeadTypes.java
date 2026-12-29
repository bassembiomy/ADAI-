package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;

/** Writes types, specialization, multiplicity and value. Still a stub (K3). */
final class HeadTypes implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("typedBy", "specializes", "redefines", "references", "crosses", "crossMultiplicity", "multiplicity", "ordered", "nonunique", "value", "valueKind");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		throw edit.refuse("'" + edit.field + "' cannot be written yet");
	}
}
