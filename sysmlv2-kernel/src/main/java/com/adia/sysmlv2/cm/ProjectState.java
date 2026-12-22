package com.adia.sysmlv2.cm;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The mutable part of a project; commits themselves never change. */
public final class ProjectState {
	public record Branch(String id, String name, String head, String created) {
	}

	public record Tag(String id, String name, String commit, String created) {
	}

	public final String id;
	public final String name;
	public final String description;
	public final String created;
	public final String defaultBranch;
	public final Map<String, Branch> branches = new LinkedHashMap<>();
	public final Map<String, Tag> tags = new LinkedHashMap<>();
	/** Stored queries as they were sent, by id. */
	public final Map<String, Map<String, Object>> queries = new LinkedHashMap<>();
	/** Commit ids in the order of creation, so a commit always follows its previous ones. */
	public final List<String> commits = new ArrayList<>();

	public ProjectState(String id, String name, String description, String created, String defaultBranch) {
		this.id = id;
		this.name = name;
		this.description = description;
		this.created = created;
		this.defaultBranch = defaultBranch;
	}
}
