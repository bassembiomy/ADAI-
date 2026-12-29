package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import com.adia.sysmlv2.model.LineEnds;
import com.adia.sysmlv2.model.SourceFile;

/** Replacement of a range of one file; all other text stays byte-identical. */
public record Splice(String file, int start, int end, String text) {
	static List<SourceFile> apply(List<SourceFile> files, List<Splice> splices) {
		List<SourceFile> result = new ArrayList<>(files.size());
		for (SourceFile file : files) {
			List<Splice> own = splices.stream().filter(s -> s.file.equals(file.path))
					.sorted(Comparator.comparingInt(Splice::start).thenComparingInt(Splice::end)).toList();
			if (own.isEmpty()) {
				result.add(file);
				continue;
			}
			StringBuilder out = new StringBuilder();
			int copied = 0;
			for (Splice splice : own) {
				if (splice.start < copied) throw Edits.invalid("the edit overlaps itself");
				out.append(file.text, copied, splice.start).append(LineEnds.like(file.text, splice.text));
				copied = splice.end;
			}
			result.add(new SourceFile(file.path, out.append(file.text.substring(copied)).toString()));
		}
		return result;
	}
}
