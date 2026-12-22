package com.adia.sysmlv2.api;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * The elements of a commit as OMG API payloads, with memberships, typings and specializations
 * materialised as relationship elements. Payloads carry no text positions, so they compare by content.
 */
final class Payloads {
	private final Map<String, Map<String, Object>> byId = new LinkedHashMap<>();
	private final List<String> roots = new ArrayList<>();
	private final List<Map<String, Object>> relationships = new ArrayList<>();

	Payloads(Workspace workspace) {
		ElementView view = new ElementView(workspace.elements);
		for (Element e : workspace.elements) byId.put(e.id, element(view, e));
		for (Element e : workspace.elements) {
			if (e.owner.owner == null) roots.add(e.id);
			else membership(e);
			specializations(e);
		}
		for (Map<String, Object> payload : byId.values()) {
			if (payload.containsKey("source")) relationships.add(payload);
		}
	}

	Map<String, Map<String, Object>> byId() {
		return byId;
	}

	List<String> roots() {
		return roots;
	}

	/** Relationships in which the element is a source ("out"), a target ("in") or either. */
	List<Map<String, Object>> relationships(String id, String direction) {
		Map<String, Object> link = link(id);
		return relationships.stream().filter(r -> !direction.equals("in") && ((List<?>) r.get("source")).contains(link)
				|| !direction.equals("out") && ((List<?>) r.get("target")).contains(link)).toList();
	}

	static Map<String, Object> link(String id) {
		return ElementView.object("@id", id);
	}

	private static Map<String, Object> element(ElementView view, Element e) {
		Map<String, Object> out = view.element(e);
		for (String dropped : List.of("id", "ownerId", "childIds", "file", "range", "nameRange", "bodyRange", "ends",
				"types", "specializes", "redefines", "references")) {
			out.remove(dropped);
		}
		Map<String, Object> payload = ElementView.object("@id", e.id, "@type", e.metaclass, "elementId", e.id);
		out.remove("@type");
		payload.putAll(out);
		payload.put("owner", e.owner.owner == null ? null : link(e.owner.id));
		payload.put("ownedElement", e.children.stream().map(c -> link(c.id)).toList());
		payload.put("ownedRelationship", new ArrayList<>());
		ends(e, payload);
		return payload;
	}

	/** Dependencies, connectors, imports and the like are relationships themselves. */
	private static void ends(Element e, Map<String, Object> payload) {
		if (e.isImport()) {
			if (e.target != null && e.target.target != null) {
				payload.put("source", List.of(link(e.owner.id)));
				payload.put("target", List.of(link(e.target.target.id)));
			}
			return;
		}
		List<Object> sources = new ArrayList<>();
		List<Object> targets = new ArrayList<>();
		for (Element.End end : e.ends) {
			Element target = end.ref != null ? end.ref.target : end.element;
			if (target == null || target.id == null) continue;
			boolean first = end.role.equals("source") || end.role.equals("by")
					|| end.role.equals("end") && sources.isEmpty();
			(first ? sources : targets).add(link(target.id));
		}
		if (sources.isEmpty() && targets.isEmpty()) return;
		payload.put("source", sources);
		payload.put("target", targets);
	}

	private void add(String type, Element owner, String key, Element target, String ownRole, Element own,
			String targetRole) {
		if (target == null || target.id == null) return;
		String id = UUID.nameUUIDFromBytes((owner.id + '/' + key).getBytes(StandardCharsets.UTF_8)).toString();
		Map<String, Object> payload = ElementView.object("@id", id, "@type", type, "elementId", id,
				"owningRelatedElement", link(owner.id), "source", List.of(link(own.id)), "target",
				List.of(link(target.id)), ownRole, link(own.id), targetRole, link(target.id), "isImplied", false);
		byId.put(id, payload);
		relationships.add(payload);
		Map<String, Object> holder = byId.get(owner.id);
		@SuppressWarnings("unchecked")
		List<Object> owned = (List<Object>) holder.get("ownedRelationship");
		owned.add(link(id));
	}

	private void membership(Element e) {
		Element owner = e.owner;
		boolean featured = e.isFeature() && !owner.isNamespaceOnly();
		add(featured ? "FeatureMembership" : "OwningMembership", owner, "member/" + e.id, e,
				"membershipOwningNamespace", owner, "ownedMemberElement");
	}

	private void specializations(Element e) {
		int index = 0;
		for (Ref r : e.types) {
			add("FeatureTyping", e, "typing/" + index++, r.target, "typedFeature", e, "type");
		}
		for (Ref r : e.specializes) {
			if (e.isDefinition()) {
				add("Subclassification", e, "general/" + index++, r.target, "subclassifier", e, "superclassifier");
			} else {
				add("Subsetting", e, "general/" + index++, r.target, "subsettingFeature", e, "subsettedFeature");
			}
		}
		for (Ref r : e.redefines) {
			add("Redefinition", e, "redefinition/" + index++, r.target, "redefiningFeature", e, "redefinedFeature");
		}
		for (Ref r : e.references) {
			add("ReferenceSubsetting", e, "reference/" + index++, r.target, "referencingFeature", e,
					"referencedFeature");
		}
	}
}
