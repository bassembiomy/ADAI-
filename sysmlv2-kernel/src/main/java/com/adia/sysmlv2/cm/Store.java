package com.adia.sysmlv2.cm;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import java.util.stream.Stream;

import com.adia.sysmlv2.json.Json;
import com.adia.sysmlv2.json.JsonException;

/**
 * Projects on disk: projects/{id}/project.json and projects/{id}/commits/{id}.json. Every file is
 * written to a temporary file, forced to disk and renamed into place.
 */
public final class Store {
	private final Path root;
	private final Map<String, ReentrantLock> locks = new ConcurrentHashMap<>();

	public Store(Path data) {
		this.root = data.resolve("projects");
	}

	/** Runs an operation alone on one project. */
	public <T> T locked(String project, Supplier<T> action) {
		ReentrantLock lock = locks.computeIfAbsent(requireId(project, "project"), k -> new ReentrantLock());
		lock.lock();
		try {
			// A thread that already holds the project also holds its file lock.
			return lock.getHoldCount() > 1 ? action.get() : lockedAcrossProcesses(project, action);
		} finally {
			lock.unlock();
		}
	}

	/** Waits for any other kernel on the same data folder. The lock files live outside the project. */
	@SuppressWarnings("try")
	private <T> T lockedAcrossProcesses(String project, Supplier<T> action) {
		Path file = root.resolveSibling("locks").resolve(project + ".lock");
		try {
			Files.createDirectories(file.getParent());
			try (FileChannel channel = FileChannel.open(file, StandardOpenOption.CREATE, StandardOpenOption.WRITE);
					FileLock held = channel.lock()) {
				return action.get();
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	private static String requireId(String id, String what) {
		if (!Codec.isId(id)) throw CmException.notFound(what);
		return id;
	}

	private Path directory(String project) {
		return root.resolve(requireId(project, "project"));
	}

	private Path commitFile(String project, String commit) {
		return directory(project).resolve("commits").resolve(requireId(commit, "commit") + ".json");
	}

	public boolean exists(String project) {
		return Files.exists(directory(project).resolve("project.json"));
	}

	public List<String> projectIds() {
		if (!Files.isDirectory(root)) return List.of();
		try (Stream<Path> entries = Files.list(root)) {
			return entries.map(p -> p.getFileName().toString()).filter(id -> Codec.isId(id) && exists(id)).sorted()
					.toList();
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	public ProjectState state(String project) {
		if (!exists(project)) throw CmException.notFound("project");
		ProjectState state = load(directory(project).resolve("project.json"), Codec::decodeState);
		if (!state.id.equals(project)) throw corrupt("project " + project);
		return state;
	}

	public void save(ProjectState state) {
		write(directory(state.id).resolve("project.json"), Codec.encode(state));
	}

	public Commit commit(String project, String id) {
		Path file = commitFile(project, id);
		if (!Files.exists(file)) throw CmException.notFound("commit");
		Commit commit = load(file, Codec::decodeCommit);
		if (!commit.id().equals(id)) throw corrupt("commit " + id);
		return commit;
	}

	public void save(String project, Commit commit) {
		write(commitFile(project, commit.id()), Codec.encode(commit));
	}

	public void delete(String project) {
		try (Stream<Path> entries = Files.walk(directory(project))) {
			// The state file goes first: a project without it no longer exists.
			Files.deleteIfExists(directory(project).resolve("project.json"));
			for (Path path : entries.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	/* ---- bundles ---- */

	/** The whole history of a project as one value that can be stored in a model file. */
	public Map<String, Object> bundle(String project) {
		ProjectState state = state(project);
		List<Object> commits = new ArrayList<>();
		for (String id : state.commits) commits.add(Codec.encode(commit(project, id)));
		return Codec.pairs("format", "adia-sysmlv2-history", "version", 1L, "project", Codec.encode(state), "commits",
				commits);
	}

	/** Restores a bundle after verifying all of it; history that the bundle lacks is never dropped. */
	public void restore(String project, Map<?, ?> bundle) {
		if (!"adia-sysmlv2-history".equals(bundle.get("format"))) {
			throw CmException.invalid("this is not a history bundle");
		}
		ProjectState state = Codec.decodeState(bundle.get("project"));
		if (!state.id.equals(project)) throw CmException.invalid("the bundle belongs to another project");
		List<Commit> commits = Codec.array(bundle.get("commits")).stream().map(Codec::decodeCommit).toList();
		List<String> ids = commits.stream().map(Commit::id).toList();
		boolean complete = ids.containsAll(state.commits) && state.commits.containsAll(ids)
				&& commits.stream().allMatch(c -> ids.containsAll(c.previous()))
				&& state.branches.values().stream().allMatch(b -> b.head() == null || ids.contains(b.head()))
				&& state.tags.values().stream().allMatch(t -> ids.contains(t.commit()));
		if (!complete) throw CmException.invalid("the bundle refers to commits it does not contain");
		if (exists(project) && !ids.containsAll(state(project).commits)) {
			throw new CmException(409, "HISTORY_DIVERGED", "the stored project has commits that the bundle lacks");
		}
		commits.forEach(c -> save(project, c));
		save(state);
	}

	/* ---- files ---- */

	private static CmException corrupt(String what) {
		return new CmException(500, "CORRUPT_STORE", "The stored data of " + what + " is damaged");
	}

	private static <T> T load(Path file, java.util.function.Function<Object, T> decode) {
		try {
			return decode.apply(Json.parse(Files.readString(file, StandardCharsets.UTF_8)));
		} catch (IOException | JsonException | CmException e) {
			throw corrupt(file.getFileName().toString());
		}
	}

	private static void write(Path file, Object value) {
		try {
			Files.createDirectories(file.getParent());
			Path temporary = Files.createTempFile(file.getParent(), "write", ".tmp");
			try {
				try (FileChannel channel = FileChannel.open(temporary, StandardOpenOption.WRITE)) {
					ByteBuffer bytes = ByteBuffer.wrap(Json.write(value).getBytes(StandardCharsets.UTF_8));
					while (bytes.hasRemaining()) channel.write(bytes);
					channel.force(true);
				}
				replace(temporary, file);
				force(file.getParent());
			} finally {
				Files.deleteIfExists(temporary);
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	private static void replace(Path source, Path target) throws IOException {
		try {
			Files.move(source, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
		} catch (AtomicMoveNotSupportedException e) {
			Files.move(source, target, StandardCopyOption.REPLACE_EXISTING);
		}
	}

	/** Makes the rename itself durable where the platform allows opening a directory. */
	private static void force(Path directory) {
		try (FileChannel channel = FileChannel.open(directory, StandardOpenOption.READ)) {
			channel.force(true);
		} catch (IOException e) {
			// Windows does not allow this; the file content is already forced.
		}
	}
}
