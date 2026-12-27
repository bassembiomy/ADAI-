import React from 'react';
import {
    ArrowRight, BarChart3, BoxSelect, Box, Boxes, Calculator, CheckCircle2, CircleDot, Component, Diamond, Eye, FileText,
    FolderClosed, GitBranch, Link2, ListChecks, MessageSquare, Minus, Plug, Ruler, Shapes, Sigma, Tag, Telescope, Workflow,
    type LucideIcon,
} from 'lucide-react';

const BY_BASE: Record<string, LucideIcon> = {
    Package: FolderClosed, LibraryPackage: Boxes, Part: Box, Item: Component, Attribute: Tag, Enumeration: ListChecks,
    Port: Plug, Connection: Link2, Interface: Link2, Allocation: ArrowRight, Flow: ArrowRight, Action: Workflow,
    State: CircleDot, Transition: GitBranch, Calculation: Calculator, Constraint: Sigma, AssertConstraint: Sigma,
    Requirement: FileText, Concern: FileText, SatisfyRequirement: CheckCircle2, AnalysisCase: BarChart3, Case: BarChart3,
    VerificationCase: CheckCircle2, UseCase: CircleDot, View: Eye, Viewpoint: Telescope, Rendering: Shapes, Metadata: Tag,
    Occurrence: BoxSelect, ForkNode: Minus, JoinNode: Minus, DecisionNode: Diamond, MergeNode: Diamond,
    Documentation: MessageSquare, Comment: MessageSquare, Dependency: ArrowRight,
};

export function MetaclassIcon({ metaclass }: { metaclass: string }) {
    const Icon = BY_BASE[metaclass.replace(/(Definition|Usage)$/, '')] ?? Ruler;
    return <Icon size={13} aria-hidden="true" className={/Definition$/.test(metaclass) ? 'v2-icon v2-icon-def' : 'v2-icon'} />;
}
