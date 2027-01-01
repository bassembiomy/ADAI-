package com.adia.sysmlv2.syntax;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;

/** Token cursor, names, references and error handling shared by all language layers. */
abstract class ParserBase {
	private static final int MAX_DEPTH = 200;

	protected final SourceFile file;
	private final List<Token> tokens;
	private final Set<String> reserved;
	protected final List<Diagnostic> diagnostics;
	protected int pos;
	private Hints hints;
	private int lastEnd;
	private int depth;

	ParserBase(SourceFile file, Set<String> reserved, List<Diagnostic> diagnostics) {
		this.file = file;
		this.tokens = Lexer.lex(file.text);
		this.reserved = reserved;
		this.diagnostics = diagnostics;
	}

	/* ---- cursor: comments are invisible except where the grammar asks for them ---- */

	private int skipComments(int i) {
		while (tokens.get(i).kind() == Token.Kind.COMMENT) i++;
		return i;
	}

	protected Token peek() {
		return tokens.get(skipComments(pos));
	}

	protected Token peek(int ahead) {
		int i = skipComments(pos);
		for (int k = 0; k < ahead && tokens.get(i).kind() != Token.Kind.EOF; k++) i = skipComments(i + 1);
		return tokens.get(i);
	}

	/** The next token including comments. */
	protected Token raw() {
		return tokens.get(pos);
	}

	protected Token next() {
		pos = skipComments(pos);
		Token t = tokens.get(pos);
		if (t.kind() != Token.Kind.EOF) pos++;
		lastEnd = t.end();
		return t;
	}

	protected Token nextRaw() {
		Token t = tokens.get(pos);
		if (t.kind() != Token.Kind.EOF) pos++;
		lastEnd = t.end();
		return t;
	}

	/** End offset of the last consumed token. */
	protected int lastEnd() {
		return lastEnd;
	}

	protected boolean at(String s) {
		return peek().is(s);
	}

	protected boolean atAny(String... options) {
		Token t = peek();
		for (String s : options) {
			if (t.is(s)) return true;
		}
		return false;
	}

	protected boolean atEof() {
		return peek().kind() == Token.Kind.EOF;
	}

	protected boolean accept(String s) {
		if (!at(s)) return false;
		next();
		return true;
	}

	/** Takes the word if it is next and records it as a clause of the element. */
	protected boolean accept(Element e, String word, String clause) {
		if (!at(word)) return false;
		keyword(e, clause);
		return true;
	}

	/** Takes the next token and records it as a clause of the element. */
	protected Token keyword(Element e, String clause) {
		Token t = next();
		e.mark(clause, t.start(), t.end());
		return t;
	}

	protected Token expect(Element e, String word, String clause) {
		if (!at(word)) throw error("expected '" + word + "'");
		return keyword(e, clause);
	}

	protected Token expect(String s) {
		if (!at(s)) throw error("expected '" + s + "'");
		return next();
	}

	protected SyntaxError error(String message) {
		Token t = peek();
		String found = t.kind() == Token.Kind.EOF ? "end of file" : "'" + abbreviate(t.text()) + "'";
		return new SyntaxError(t, message + " but found " + found);
	}

	private static String abbreviate(String s) {
		return s.length() > 40 ? s.substring(0, 40) + "..." : s;
	}

	protected void report(SyntaxError e) {
		int end = Math.max(e.token.end(), e.token.start());
		if (diagnostics.size() < 200) {
			if (hints == null) hints = new Hints(file, tokens, reserved);
			diagnostics.add(Diagnostic.error("SYNTAX", e.getMessage(), file, e.token.start(), end, null)
					.withFix(hints.fix(e.token, e.getMessage())).withRepairs(hints.guesses(e.token, e.getMessage())));
		}
	}

	protected void report(Diagnostic diagnostic) {
		if (diagnostics.size() < 200) diagnostics.add(diagnostic);
	}

	protected void enter() {
		if (++depth > MAX_DEPTH) throw new SyntaxError(peek(), "nesting is too deep");
	}

	protected void leave() {
		depth--;
	}

	protected int depth() {
		return depth;
	}

	protected void restoreDepth(int saved) {
		depth = saved;
	}

	/**
	 * Skips the rest of a broken member: through the next ';' or balanced '{...}' block,
	 * stopping before the '}' that closes the enclosing body.
	 */
	protected void recover(int memberStart) {
		int braces = 0;
		while (!atEof()) {
			Token t = peek();
			if (t.is("{")) {
				braces++;
			} else if (t.is("}")) {
				if (braces == 0) break;
				if (--braces == 0) {
					next();
					return;
				}
			} else if (t.is(";") && braces == 0) {
				next();
				return;
			}
			next();
		}
		if (pos == memberStart && !atEof() && !at("}")) next();
	}

	/* ---- names and references ---- */

	protected boolean isName(Token t) {
		return t.kind() == Token.Kind.QUOTED_NAME || (t.kind() == Token.Kind.NAME && !reserved.contains(t.text()));
	}

	protected boolean atName() {
		return isName(peek());
	}

	protected static String nameOf(Token t) {
		return t.kind() == Token.Kind.QUOTED_NAME ? Lexer.unquote(t.text()) : t.text();
	}

	protected Token expectName() {
		if (!atName()) throw error("expected a name");
		return next();
	}

	protected boolean atReference() {
		return atName() || (at("$") && peek(1).is("::"));
	}

	/** QualifiedName, without feature chaining. */
	protected Ref qualifiedName() {
		Ref ref = new Ref();
		if (at("$")) {
			next();
			expect("::");
			ref.global = true;
		}
		appendQualified(ref, false);
		return finish(ref);
	}

	/** QualifiedName { '.' QualifiedName }: a feature reference or feature chain. */
	protected Ref featureReference() {
		Ref ref = new Ref();
		if (at("$")) {
			next();
			expect("::");
			ref.global = true;
		}
		appendQualified(ref, false);
		while (at(".") && isName(peek(1))) {
			next();
			appendQualified(ref, true);
		}
		return finish(ref);
	}

	protected void appendQualified(Ref ref, boolean chained) {
		Token t = expectName();
		ref.segments.add(new Ref.Segment(nameOf(t), t.start(), t.end(), chained));
		while (at("::") && isName(peek(1))) {
			next();
			Token part = next();
			ref.segments.add(new Ref.Segment(nameOf(part), part.start(), part.end(), false));
		}
	}

	protected Ref finish(Ref ref) {
		ref.text = file.text.substring(ref.start(), ref.end());
		return ref;
	}
}
