package com.adia.sysmlv2.syntax;

import java.util.ArrayList;
import java.util.List;

/**
 * Tokenizer for the KerML/SysML textual notation. Line notes and multiline notes are dropped;
 * regular comments are kept because the grammar gives them meaning (doc and comment bodies).
 */
public final class Lexer {
	private static final String[] SYMBOLS = {
		"::>", ":>>", "===", "!==", ":>", "::", ":=", "==", "!=", "<=", ">=", "=>", "->", "..", ".?", "??", "**", "@@",
		":", ";", ",", "{", "}", "(", ")", "[", "]", "*", "=", "<", ">", ".", "?", "@", "#", "&", "|", "^", "~", "+",
		"-", "/", "%", "$" };

	private final String source;
	private int pos;

	private Lexer(String source) {
		this.source = source;
	}

	public static List<Token> lex(String source) {
		return new Lexer(source).run();
	}

	private List<Token> run() {
		List<Token> tokens = new ArrayList<>();
		int length = source.length();
		while (pos < length) {
			char c = source.charAt(pos);
			int start = pos;
			if (Character.isWhitespace(c) || c == '\uFEFF') {
				pos++;
			} else if (source.startsWith("//*", pos)) {
				skipPast("*/", pos + 3, start, tokens);
			} else if (source.startsWith("//", pos)) {
				while (pos < length && source.charAt(pos) != '\n') pos++;
			} else if (source.startsWith("/*", pos)) {
				int close = source.indexOf("*/", pos + 2);
				pos = close < 0 ? length : close + 2;
				tokens.add(token(close < 0 ? Token.Kind.INVALID : Token.Kind.COMMENT, start));
			} else if (isNameStart(c)) {
				while (pos < length && isNamePart(source.charAt(pos))) pos++;
				tokens.add(token(Token.Kind.NAME, start));
			} else if (isDigit(c) || (c == '.' && pos + 1 < length && isDigit(source.charAt(pos + 1)))) {
				tokens.add(number(start));
			} else if (c == '\'' || c == '"') {
				tokens.add(quoted(start, c));
			} else {
				tokens.add(symbol(start));
			}
		}
		tokens.add(new Token(Token.Kind.EOF, "", length, length));
		return tokens;
	}

	private void skipPast(String close, int from, int start, List<Token> tokens) {
		int at = source.indexOf(close, from);
		if (at < 0) {
			pos = source.length();
			tokens.add(token(Token.Kind.INVALID, start));
		} else {
			pos = at + close.length();
		}
	}

	private Token number(int start) {
		Token.Kind kind = Token.Kind.INTEGER;
		digits();
		if (pos + 1 < source.length() && source.charAt(pos) == '.' && isDigit(source.charAt(pos + 1))) {
			pos++;
			digits();
			kind = Token.Kind.REAL;
		}
		if (pos < source.length() && (source.charAt(pos) == 'e' || source.charAt(pos) == 'E')) {
			int mark = pos++;
			if (pos < source.length() && (source.charAt(pos) == '+' || source.charAt(pos) == '-')) pos++;
			if (pos < source.length() && isDigit(source.charAt(pos))) {
				digits();
				kind = Token.Kind.REAL;
			} else {
				pos = mark;
			}
		}
		return token(kind, start);
	}

	private void digits() {
		while (pos < source.length() && isDigit(source.charAt(pos))) pos++;
	}

	private Token quoted(int start, char quote) {
		pos++;
		while (pos < source.length()) {
			char c = source.charAt(pos);
			if (c == '\\') {
				pos += 2;
				continue;
			}
			if (c == '\n' && quote == '\'') break;
			pos++;
			if (c == quote) return token(quote == '\'' ? Token.Kind.QUOTED_NAME : Token.Kind.STRING, start);
		}
		pos = Math.min(pos, source.length());
		return token(Token.Kind.INVALID, start);
	}

	private Token symbol(int start) {
		for (String s : SYMBOLS) {
			if (source.startsWith(s, pos)) {
				pos += s.length();
				return new Token(Token.Kind.SYMBOL, s, start, pos);
			}
		}
		pos++;
		return token(Token.Kind.INVALID, start);
	}

	private Token token(Token.Kind kind, int start) {
		return new Token(kind, source.substring(start, pos), start, pos);
	}

	private static boolean isDigit(char c) {
		return c >= '0' && c <= '9';
	}

	private static boolean isNameStart(char c) {
		return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
	}

	private static boolean isNamePart(char c) {
		return isNameStart(c) || isDigit(c);
	}

	/** Text of a quoted token without quotes and with escapes applied. */
	public static String unquote(String text) {
		StringBuilder out = new StringBuilder();
		for (int i = 1; i < text.length() - 1; i++) {
			char c = text.charAt(i);
			if (c == '\\' && i + 1 < text.length() - 1) {
				char next = text.charAt(++i);
				c = switch (next) {
					case 'b' -> '\b';
					case 'f' -> '\f';
					case 'n' -> '\n';
					case 'r' -> '\r';
					case 't' -> '\t';
					default -> next;
				};
			}
			out.append(c);
		}
		return out.toString();
	}
}
