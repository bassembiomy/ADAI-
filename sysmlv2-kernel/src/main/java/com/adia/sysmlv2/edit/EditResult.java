package com.adia.sysmlv2.edit;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;

/** The edited files with their linked workspace; createdId and idMap are null when not applicable. */
public record EditResult(List<SourceFile> files, Workspace workspace, String createdId, Map<String, String> idMap) {
}
