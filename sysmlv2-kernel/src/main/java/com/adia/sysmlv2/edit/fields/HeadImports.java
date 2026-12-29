package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;

/** Writes packages, imports, exposes, aliases, dependencies and annotated elements. Still a stub (K3). */
final class HeadImports implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("packageKind", "target", "importScope", "importAll", "recursive", "filters", "clients", "suppliers", "about");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		throw edit.refuse("'" + edit.field + "' cannot be written yet");
	}
}
