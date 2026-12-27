package com.adia.sysmlv2.api;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.cm.Commit;
import com.adia.sysmlv2.cm.ProjectState;
import com.adia.sysmlv2.cm.Repository;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.validate.Validator;

/** Configuration management: the OMG Systems Modeling API paths and the text-based ADIA extension. */
final class CmRoutes {
	private static final int PAGE = 100;
	private static final int MAX_PAGE = 1000;
	private static final int CACHED_COMMITS = 4;

	private final Library library;
	private final Repository repository;
	/** Commits are immutable, so their payloads can be kept. */
	private final Map<String, Payloads> cache = new LinkedHashMap<>(8, 0.75f, true) {
		private static final long serialVersionUID = 1L;

		@Override
		protected boolean removeEldestEntry(Map.Entry<String, Payloads> eldest) {
			return size() > CACHED_COMMITS;
		}
	};

	CmRoutes(Library library, Repository repository) {
		this.library = library;
		this.repository = repository;
	}

	void register(Router router) {
		router.add("GET", "/projects", this::projects);
		router.add("POST", "/projects", this::createProject);
		router.add("GET", "/projects/{p}", r -> project(repository.project(r.param("p"))));
		router.add("PUT", "/projects/{p}", this::updateProject);
		router.add("DELETE", "/projects/{p}", this::deleteProject);
		router.add("GET", "/projects/{p}/branches", this::branches);
		router.add("POST", "/projects/{p}/branches", this::createBranch);
		router.add("GET", "/projects/{p}/branches/{b}", this::branch);
		router.add("DELETE", "/projects/{p}/branches/{b}", this::deleteBranch);
		router.add("GET", "/projects/{p}/tags", this::tags);
		router.add("POST", "/projects/{p}/tags", this::createTag);
		router.add("GET", "/projects/{p}/tags/{t}", this::tag);
		router.add("DELETE", "/projects/{p}/tags/{t}", this::deleteTag);
		router.add("GET", "/projects/{p}/commits", this::commits);
		router.add("GET", "/projects/{p}/commits/{c}",
				r -> commit(r.param("p"), repository.commit(r.param("p"), r.param("c"))));
		router.add("GET", "/projects/{p}/commits/{c}/elements", this::elements);
		router.add("GET", "/projects/{p}/commits/{c}/elements/{e}", this::element);
		router.add("GET", "/projects/{p}/commits/{c}/elements/{e}/relationships", this::relationships);
		router.add("GET", "/projects/{p}/commits/{c}/roots", this::roots);
		router.add("GET", "/projects/{p}/commits/{c}/diff", this::diff);
		router.add("GET", "/projects/{p}/queries", this::queries);
		router.add("POST", "/projects/{p}/queries", this::createQuery);
		router.add("GET", "/projects/{p}/queries/{q}", this::query);
		router.add("DELETE", "/projects/{p}/queries/{q}", this::deleteQuery);
		router.add("POST", "/projects/{p}/query-results", this::queryResults);
		router.add("POST", "/adia/v1/projects/{p}/commits", this::commitFiles);
		router.add("GET", "/adia/v1/projects/{p}/commits/{c}/files", this::files);
		router.add("POST", "/adia/v1/projects/{p}/merge", this::merge);
		router.add("GET", "/adia/v1/projects/{p}/bundle", r -> repository.store.locked(r.param("p"),
				() -> repository.store.bundle(r.param("p"))));
		router.add("PUT", "/adia/v1/projects/{p}/bundle", this::restore);
	}

	/* ---- paging ---- */

	private static Object page(Request request, List<Map<String, Object>> items) {
		int size = PAGE;
		String given = request.query().get("page[size]");
		if (given != null) {
			try {
				size = Math.max(1, Math.min(MAX_PAGE, Integer.parseInt(given)));
			} catch (NumberFormatException e) {
				throw ApiException.badRequest("'page[size]' must be a number");
			}
		}
		int from = 0;
		String after = request.query().get("page[after]");
		if (after != null) {
			while (from < items.size() && !after.equals(items.get(from).get("@id"))) from++;
			if (from == items.size()) throw ApiException.badRequest("Unknown 'page[after]' cursor");
			from++;
		}
		int to = (int) Math.min(items.size(), (long) from + size);
		if (to >= items.size()) return items.subList(from, to);
		StringBuilder next = new StringBuilder("<").append(request.path()).append('?');
		request.query().forEach((k, v) -> {
			if (!k.startsWith("page[")) next.append(encode(k)).append('=').append(encode(v)).append('&');
		});
		next.append("page%5Bafter%5D=").append(encode(String.valueOf(items.get(to - 1).get("@id"))))
				.append("&page%5Bsize%5D=").append(size).append(">; rel=\"next\"");
		return new Reply(200, items.subList(from, to), Map.of("Link", next.toString()));
	}

	private static String encode(String s) {
		return URLEncoder.encode(s, StandardCharsets.UTF_8);
	}

	/* ---- projects, branches, tags, commits ---- */

	private static Map<String, Object> record(String id, String type) {
		return ElementView.object("@id", id, "@type", type);
	}

	private static Object linkOrNull(String id) {
		return id == null ? null : Payloads.link(id);
	}

	private static Map<String, Object> project(ProjectState s) {
		Map<String, Object> out = record(s.id, "Project");
		out.put("name", s.name);
		out.put("description", s.description);
		out.put("created", s.created);
		out.put("defaultBranch", Payloads.link(s.defaultBranch));
		return out;
	}

	private static Map<String, Object> branchRecord(String project, ProjectState.Branch b) {
		Map<String, Object> out = record(b.id(), "Branch");
		out.put("name", b.name());
		out.put("head", linkOrNull(b.head()));
		out.put("referencedCommit", linkOrNull(b.head()));
		out.put("created", b.created());
		out.put("owningProject", Payloads.link(project));
		return out;
	}

	private static Map<String, Object> tagRecord(String project, ProjectState.Tag t) {
		Map<String, Object> out = record(t.id(), "Tag");
		out.put("name", t.name());
		out.put("taggedCommit", Payloads.link(t.commit()));
		out.put("referencedCommit", Payloads.link(t.commit()));
		out.put("created", t.created());
		out.put("owningProject", Payloads.link(project));
		return out;
	}

	private static Map<String, Object> commit(String project, Commit c) {
		Map<String, Object> out = record(c.id(), "Commit");
		out.put("created", c.created());
		out.put("description", c.description());
		out.put("author", c.author());
		out.put("previousCommit", c.previous().stream().map(Payloads::link).toList());
		out.put("owningProject", Payloads.link(project));
		return out;
	}

	private static String text(Map<?, ?> body, String key, String fallback) {
		Object value = body.get(key);
		if (value == null) return fallback;
		if (value instanceof String s) return s;
		throw ApiException.badRequest("'" + key + "' must be a string");
	}

	/** The id of a {"@id": ...} link. */
	private static String linked(Map<?, ?> body, String key) {
		if (body.get(key) == null) return null;
		if (body.get(key) instanceof Map<?, ?> link && link.get("@id") instanceof String id) return id;
		throw ApiException.badRequest("'" + key + "' must be a link with '@id'");
	}

	private Object projects(Request r) {
		return page(r, repository.projects().stream().map(CmRoutes::project).toList());
	}

	private Object createProject(Request r) {
		Map<?, ?> body = r.object();
		return Reply.created(
				project(repository.createProject(text(body, "name", null), text(body, "description", ""))));
	}

	private Object updateProject(Request r) {
		Map<?, ?> body = r.object();
		return project(repository.updateProject(r.param("p"), text(body, "name", null), text(body, "description", null),
				linked(body, "defaultBranch")));
	}

	private Object deleteProject(Request r) {
		Map<String, Object> removed = project(repository.project(r.param("p")));
		repository.deleteProject(r.param("p"));
		return removed;
	}

	private Object branches(Request r) {
		String p = r.param("p");
		return page(r, repository.project(p).branches.values().stream().map(b -> branchRecord(p, b)).toList());
	}

	private Object branch(Request r) {
		ProjectState.Branch branch = repository.project(r.param("p")).branches.get(r.param("b"));
		if (branch == null) throw new ApiException(404, "NOT_FOUND", "No such branch");
		return branchRecord(r.param("p"), branch);
	}

	private Object createBranch(Request r) {
		Map<?, ?> body = r.object();
		return Reply.created(branchRecord(r.param("p"),
				repository.createBranch(r.param("p"), text(body, "name", null), linked(body, "head"))));
	}

	private Object deleteBranch(Request r) {
		Object removed = branch(r);
		repository.deleteBranch(r.param("p"), r.param("b"));
		return removed;
	}

	private Object tags(Request r) {
		String p = r.param("p");
		return page(r, repository.project(p).tags.values().stream().map(t -> tagRecord(p, t)).toList());
	}

	private Object tag(Request r) {
		ProjectState.Tag tag = repository.project(r.param("p")).tags.get(r.param("t"));
		if (tag == null) throw new ApiException(404, "NOT_FOUND", "No such tag");
		return tagRecord(r.param("p"), tag);
	}

	private Object createTag(Request r) {
		Map<?, ?> body = r.object();
		return Reply.created(tagRecord(r.param("p"),
				repository.createTag(r.param("p"), text(body, "name", null), linked(body, "taggedCommit"))));
	}

	private Object deleteTag(Request r) {
		Object removed = tag(r);
		repository.deleteTag(r.param("p"), r.param("t"));
		return removed;
	}

	private Object commits(Request r) {
		String p = r.param("p");
		return page(r, repository.commits(p).stream().map(c -> commit(p, c)).toList());
	}

	private Object commitFiles(Request r) {
		Map<?, ?> body = r.object();
		Commit commit = repository.commitFiles(r.param("p"), text(body, "branchId", null),
				text(body, "description", ""), text(body, "author", ""), Request.files(body),
				body.get("attachments"), body.containsKey("baseCommitId"), body.get("baseCommitId"));
		return Reply.created(commit(r.param("p"), commit));
	}

	private Object files(Request r) {
		return snapshot(repository.commit(r.param("p"), r.param("c")));
	}

	private static Map<String, Object> snapshot(Commit commit) {
		Map<String, Object> out = ElementView.object("files",
				commit.files().stream().map(f -> ElementView.object("path", f.path, "text", f.text)).toList());
		if (commit.attachments() != null) out.put("attachments", commit.attachments());
		return out;
	}

	private Object merge(Request r) {
		Map<?, ?> body = r.object();
		Repository.MergeOutcome outcome = repository.merge(r.param("p"), text(body, "sourceBranchId", null),
				text(body, "targetBranchId", null), text(body, "author", ""), this::errors);
		if (outcome.commit() != null) {
			Map<String, Object> merged = new LinkedHashMap<>(commit(r.param("p"), outcome.commit()));
			merged.putAll(snapshot(outcome.commit()));
			return Reply.created(merged);
		}
		List<Object> conflicts = new ArrayList<>();
		outcome.conflicts().forEach(c -> conflicts.add(ElementView.object("file", c.file(), "qualifiedName",
				c.element(), "message", c.message())));
		throw new ApiException(409, "MERGE_CONFLICT", "The branches conflict", Map.of(),
				Map.of("conflicts", conflicts));
	}

	private List<String> errors(List<SourceFile> files) {
		Workspace workspace = new Workspace(library, files);
		Validator.validate(workspace);
		return workspace.diagnostics.stream().filter(d -> d.severity().equals("error"))
				.map(d -> d.code() + ": " + d.message()).toList();
	}

	private Object restore(Request r) {
		Map<?, ?> body = r.object();
		return repository.store.locked(r.param("p"), () -> repository.store.restore(r.param("p"), body));
	}

	/* ---- model content of a commit ---- */

	private Payloads payloads(String project, String commitId) {
		Commit commit = repository.commit(project, commitId);
		String key = project + '/' + commitId;
		synchronized (cache) {
			Payloads found = cache.get(key);
			if (found != null) return found;
		}
		Payloads built = new Payloads(new Workspace(library, commit.files()));
		synchronized (cache) {
			cache.put(key, built);
		}
		return built;
	}

	private Object elements(Request r) {
		return page(r, List.copyOf(payloads(r.param("p"), r.param("c")).byId().values()));
	}

	private static Map<String, Object> found(Payloads payloads, String id) {
		Map<String, Object> element = payloads.byId().get(id);
		if (element == null) throw new ApiException(404, "NOT_FOUND", "No such element");
		return element;
	}

	private Object element(Request r) {
		return found(payloads(r.param("p"), r.param("c")), r.param("e"));
	}

	private Object relationships(Request r) {
		Payloads payloads = payloads(r.param("p"), r.param("c"));
		found(payloads, r.param("e"));
		String direction = r.query().getOrDefault("direction", "both");
		if (!List.of("in", "out", "both").contains(direction)) {
			throw ApiException.badRequest("'direction' must be in, out or both");
		}
		return page(r, payloads.relationships(r.param("e"), direction));
	}

	private Object roots(Request r) {
		Payloads payloads = payloads(r.param("p"), r.param("c"));
		return page(r, payloads.roots().stream().map(payloads.byId()::get).toList());
	}

	private Object diff(Request r) {
		String base = r.query().get("baseCommitId");
		if (base == null) throw ApiException.badRequest("'baseCommitId' is required");
		Payloads before = payloads(r.param("p"), base);
		Payloads after = payloads(r.param("p"), r.param("c"));
		Set<String> ids = new LinkedHashSet<>(before.byId().keySet());
		ids.addAll(after.byId().keySet());
		List<Map<String, Object>> result = new ArrayList<>();
		for (String id : ids) {
			Map<String, Object> old = before.byId().get(id);
			Map<String, Object> now = after.byId().get(id);
			if (old != null && old.equals(now)) continue;
			result.add(ElementView.object("@id", id, "@type", "DataDifference", "baseData", version(id, old),
					"compareData", version(id, now)));
		}
		return page(r, result);
	}

	private static Object version(String id, Map<String, Object> payload) {
		return payload == null ? null
				: ElementView.object("@type", "DataVersion", "identity", Payloads.link(id), "payload", payload);
	}

	/* ---- queries ---- */

	private Object queries(Request r) {
		return page(r, List.copyOf(repository.project(r.param("p")).queries.values()));
	}

	private Object query(Request r) {
		Map<String, Object> query = repository.project(r.param("p")).queries.get(r.param("q"));
		if (query == null) throw new ApiException(404, "NOT_FOUND", "No such query");
		return query;
	}

	private Object createQuery(Request r) {
		return Reply.created(repository.saveQuery(r.param("p"), r.object()));
	}

	private Object deleteQuery(Request r) {
		Object removed = query(r);
		repository.deleteQuery(r.param("p"), r.param("q"));
		return removed;
	}

	private Object queryResults(Request r) {
		String commit = r.query().get("commitId");
		if (commit == null) {
			ProjectState state = repository.project(r.param("p"));
			commit = state.branches.get(state.defaultBranch).head();
			if (commit == null) throw new ApiException(404, "NOT_FOUND", "The project has no commit");
		}
		return page(r, Queries.run(r.object(), payloads(r.param("p"), commit).byId().values()));
	}
}
