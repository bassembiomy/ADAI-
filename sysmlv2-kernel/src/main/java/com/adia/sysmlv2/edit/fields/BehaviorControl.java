package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;

/** Writes guards, conditions, loops, initial and parallel states, satisfaction. Still a stub (K4). */
final class BehaviorControl implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("guard", "otherwise", "condition", "until", "else", "loopVariable", "loopOver", "initialState", "parallel", "by", "negated");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		throw edit.refuse("'" + edit.field + "' cannot be written yet");
	}
}
