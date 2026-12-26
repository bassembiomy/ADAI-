package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Element;

/** New requirement ids that continue the pattern in use: the text before the number, and its digits. */
final class RequirementIds {
	private static final Pattern NUMBERED = Pattern.compile("(.*?)(\\d{1,15})");

	private record Series(String prefix, int width) {
	}

	private static final class Count {
		private int used;
		private long highest;
	}

	/** The series in use, in the whole model and among the members of each owner. */
	private final Map<Series, Count> all = new java.util.LinkedHashMap<>();
	private final Map<Element, Map<Series, Count>> beside = new HashMap<>();

	RequirementIds(List<Element> requirements) {
		for (Element e : requirements) {
			if (e.declaredShortName == null) continue;
			Matcher m = NUMBERED.matcher(e.declaredShortName);
			if (!m.matches()) continue;
			String digits = m.group(2);
			Series series = new Series(m.group(1), digits.startsWith("0") ? digits.length() : 0);
			long number = Long.parseLong(digits);
			for (Map<Series, Count> counts : List.of(all, beside.computeIfAbsent(e.owner,
					k -> new java.util.LinkedHashMap<>()))) {
				Count count = counts.computeIfAbsent(series, k -> new Count());
				count.used++;
				count.highest = Math.max(count.highest, number);
			}
		}
	}

	/** The next free id beside this requirement; it is added to {@code taken}. */
	String next(Element requirement, java.util.Set<String> taken) {
		Series series = common(beside.getOrDefault(requirement.owner, Map.of()));
		if (series == null) series = common(all);
		if (series == null) series = new Series("R", 0);
		Count count = all.computeIfAbsent(series, k -> new Count());
		String id;
		do {
			String digits = Long.toString(++count.highest);
			id = series.prefix() + "0".repeat(Math.max(0, series.width() - digits.length())) + digits;
		} while (!taken.add(id));
		return id;
	}

	private static Series common(Map<Series, Count> counts) {
		List<Series> found = new ArrayList<>(counts.keySet());
		Series best = null;
		for (Series series : found) {
			if (best == null || counts.get(series).used > counts.get(best).used) best = series;
		}
		return best;
	}
}
