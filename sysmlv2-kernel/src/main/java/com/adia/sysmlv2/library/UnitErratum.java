package com.adia.sysmlv2.library;

/** A correction of a conversion factor that a standard library publishes wrongly. */
public record UnitErratum(String element, double published, double corrected, String reason, String source) {
}
