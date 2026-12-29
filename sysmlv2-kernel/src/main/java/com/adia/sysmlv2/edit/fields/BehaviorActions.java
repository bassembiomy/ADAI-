package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;

/** Writes actions of states, transitions and action nodes. Still a stub (K4). */
final class BehaviorActions implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("effect", "entry", "do", "exit", "step", "sends", "via", "to", "assigned", "newValue", "terminates");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		throw edit.refuse("'" + edit.field + "' cannot be written yet");
	}
}
