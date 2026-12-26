package com.adia.sysmlv2.cm;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.SourceFile;

/** An immutable version of a project's files; a merge has two previous commits. */
public record Commit(String id, String created, String description, String author, List<String> previous,
		List<SourceFile> files, Map<String, Object> attachments) {
}
