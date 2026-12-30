module org.enso.runtime.version.manager {
  // Nothing here uses it, but it puts `java.sql` in the engine's boot layer,
  // where the JDBC drivers of the standard libraries need it.
  requires java.sql;
  requires scala.library;
  requires org.apache.commons.compress;
  requires org.slf4j;
  requires org.enso.cli;
  requires org.enso.distribution;
  requires org.enso.downloader;
  requires org.enso.editions;
  requires org.enso.editions.updater;
  requires org.enso.logging.utils;
  requires org.enso.pkg;
  requires org.enso.process.utils;
  requires org.enso.semver;
  requires org.enso.scala.yaml;
  // For com.typesafe.scalalogging.Logger
  requires org.enso.scala.wrapper;
  requires org.enso.version.output;
  requires org.yaml.snakeyaml;

  exports org.enso.runtimeversionmanager;
  exports org.enso.runtimeversionmanager.config;
  exports org.enso.runtimeversionmanager.components;
  exports org.enso.runtimeversionmanager.releases.engine;
  exports org.enso.runtimeversionmanager.releases.graalvm;
}
