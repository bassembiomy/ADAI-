package com.adia.sysmlv2.edit.fields;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.edit.FieldWriter;

/**
 * Which class writes which field. {@code SetOp} asks here for every field it does not write itself; a group that
 * takes over such a field removes its case there.
 */
public final class Writers {
	private static final Map<String, FieldWriter> BY_FIELD = new HashMap<>();

	static {
		for (FieldWriter writer : List.of(new HeadNaming(), new HeadTypes(), new HeadModifiers(), new HeadImports(), new HeadMetadata(), new ConnectorEnds(), new BehaviorTriggers(), new BehaviorActions(), new BehaviorControl(), new InheritedValues())) {
			for (String field : writer.fields()) {
				if (BY_FIELD.put(field, writer) != null) throw new IllegalStateException("two writers for " + field);
			}
		}
	}

	private Writers() {
	}

	/** The writer of the field, or null. */
	public static FieldWriter of(String field) {
		int colon = field.indexOf(':');
		return BY_FIELD.get(colon < 0 ? field : field.substring(0, colon + 1));
	}
}
