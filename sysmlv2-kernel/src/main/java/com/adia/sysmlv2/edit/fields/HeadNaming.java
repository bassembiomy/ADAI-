package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;

/** Writes names, documentation and other notes. Still a stub (K3). */
final class HeadNaming implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("name", "shortName", "doc", "body", "locale", "language", "keywords");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		throw edit.refuse("'" + edit.field + "' cannot be written yet");
	}
}
