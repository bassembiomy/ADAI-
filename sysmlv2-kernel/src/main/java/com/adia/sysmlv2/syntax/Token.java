package com.adia.sysmlv2.syntax;

/** A lexical token; offsets are UTF-16 indices into the source. */
public record Token(Kind kind, String text, int start, int end) {
	public enum Kind { NAME, QUOTED_NAME, STRING, INTEGER, REAL, SYMBOL, COMMENT, INVALID, EOF }

	public boolean is(String symbolOrWord) {
		return (kind == Kind.SYMBOL || kind == Kind.NAME) && text.equals(symbolOrWord);
	}
}
