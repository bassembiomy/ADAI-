package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;

/** Writes characteristics written before the keyword. Still a stub (K3). */
final class HeadModifiers implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("abstract", "reference", "derived", "constant", "variation", "variant", "end", "individual", "portion", "return", "direction", "visibility");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		throw edit.refuse("'" + edit.field + "' cannot be written yet");
	}
}
