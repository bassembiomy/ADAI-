package com.adia.sysmlv2.edit;

import java.util.List;
import java.util.Set;

/** Writes a group of fields of the property form; the classes are in {@code edit.fields}. */
public interface FieldWriter {
	/** The field names; a name ending in ':' stands for every field that starts with it. */
	Set<String> fields();

	/** The splices that give the element the value. {@code set} applies them and refuses what they would harm. */
	List<Splice> write(FieldEdit edit);
}
