/** The popup of a TypePicker: the choices in folding groups, one per library. */
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { usePlacement } from './editor/editorPopups';
import { MetaclassIcon } from './icons';
import type { TypeChoice, TypeGroup } from './typeChoices';

/** Rows shown of one section. */
const LIMIT = 200;
/** A longer group is closed until something is typed. */
const SHORT = 12;

const isOpen = (group: TypeGroup, folded: Record<string, boolean>, searching: boolean) =>
    folded[group.id] ?? (searching || group.choices.length <= SHORT);

interface Section { id: string; title: string | null; open: boolean; choices: TypeChoice[]; more: number }
/** The sections of an open group; those of a long group fold too, and only its first one is open. */
function sectionsOf(group: TypeGroup, folded: Record<string, boolean>, searching: boolean): Section[] {
    const titles = [...new Set(group.choices.map(choice => choice.section))];
    const first = titles.find(title => title !== null);
    return titles.map(title => {
        const id = `${group.id}/${title ?? ''}`;
        const choices = group.choices.filter(choice => choice.section === title);
        const open = title === null || (folded[id] ?? (searching || group.choices.length <= SHORT || title === first));
        return { id, title, open, choices: choices.slice(0, LIMIT), more: choices.length - LIMIT };
    });
}

/** The choices that can be seen, in their order: what the arrow keys walk through. */
export const openRows = (groups: TypeGroup[], folded: Record<string, boolean>, searching: boolean): TypeChoice[] =>
    groups.flatMap(group => (isOpen(group, folded, searching)
        ? sectionsOf(group, folded, searching).flatMap(section => (section.open ? section.choices : [])) : []));

export function TypeList({ id, groups, folded, searching, marked, loading, field, onFold, onPick, onUse }: {
    id: string;
    groups: TypeGroup[];
    folded: Record<string, boolean>;
    searching: boolean;
    marked: number;
    loading: boolean;
    field: React.RefObject<HTMLInputElement | null>;
    onFold: (group: string, wasOpen: boolean) => void;
    onPick: (choice: TypeChoice) => void;
    onUse: (group: TypeGroup) => void;
}) {
    const ref = usePlacement(() => {
        const input = field.current;
        if (!input) return null;
        const { left, top, bottom } = input.getBoundingClientRect();
        // In a dialog the list goes below the whole card or above the field, so that its buttons stay free.
        return { left, top, bottom: input.closest('.v2-modal-card')?.getBoundingClientRect().bottom ?? bottom };
    });
    useEffect(() => { document.getElementById(`${id}-${marked}`)?.scrollIntoView?.({ block: 'nearest' }); }, [id, marked]);

    let index = 0;
    return createPortal(
        <div ref={ref} id={id} role="listbox" aria-label="Choices" data-testid="v2-types" className="v2-types ui-card" data-help-topic="sysml-v2-libraries"
            onMouseDown={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
            {groups.map(group => {
                const open = isOpen(group, folded, searching);
                return (
                    <div key={group.id} role="group" aria-label={group.title}>
                        <div className="v2-type-head" data-help-topic="sysml-v2-libraries">
                            <button type="button" tabIndex={-1} data-testid="v2-type-group" data-help-topic="sysml-v2-libraries" aria-expanded={open}
                                title={group.title} onClick={() => onFold(group.id, open)}>
                                {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                                <strong>{group.title}</strong>
                                {group.badge && <span className="v2-type-badge">{group.badge}</span>}
                                {group.choices.length > 0 && <span className="v2-type-count">{group.choices.length}</span>}
                            </button>
                            {group.source === 'shelf' && (
                                <button type="button" tabIndex={-1} className="ui-control v2-button" data-testid="v2-type-use" data-help-topic="sysml-v2-libraries"
                                    onClick={() => onUse(group)}>Use in this model</button>
                            )}
                        </div>
                        {open && group.note && <p className="v2-type-note">{group.note}</p>}
                        {open && sectionsOf(group, folded, searching).map(section => (
                            <React.Fragment key={section.id}>
                                {section.title && (
                                    <button type="button" tabIndex={-1} className="v2-type-section" data-testid="v2-type-section" data-help-topic="sysml-v2-libraries"
                                        aria-expanded={section.open} onClick={() => onFold(section.id, section.open)}>
                                        {section.open ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
                                        {section.title}<span className="v2-type-count">{section.choices.length + Math.max(0, section.more)}</span>
                                    </button>
                                )}
                                {section.open && section.choices.map(choice => {
                                    const at = index++;
                                    return (
                                        <div key={choice.element.id} id={`${id}-${at}`} role="option" aria-selected={at === marked} data-help-topic="sysml-v2-libraries"
                                            title={choice.element.qualifiedName ?? choice.name} onClick={() => onPick(choice)}>
                                            <MetaclassIcon metaclass={choice.element['@type']} />
                                            <span className="v2-type-name">{choice.name}</span>
                                            <span className="v2-type-detail">{choice.detail}</span>
                                        </div>
                                    );
                                })}
                                {section.open && section.more > 0 && <p className="v2-type-note">… {section.more} more, type to search</p>}
                            </React.Fragment>
                        ))}
                    </div>
                );
            })}
            {loading && <p className="v2-type-note" role="status">Loading libraries…</p>}
            {!loading && !groups.length && <p className="v2-type-note">Nothing matches. The typed name is kept.</p>}
        </div>,
        document.body,
    );
}
