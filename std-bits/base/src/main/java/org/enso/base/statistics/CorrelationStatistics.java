package org.enso.base.statistics;

import org.graalvm.polyglot.Context;

/** Class to compute covariance and correlations between series. */
public class CorrelationStatistics {
  private long count = 0;
  private double totalX = 0.0;
  private double totalXX = 0.0;
  private double totalY = 0.0;
  private double totalYY = 0.0;
  private double totalXY = 0.0;

  // The same sums, of the deviations from the first pair: of the values themselves, large numbers
  // that lie close together would have no digits left for the differences between them.
  private double originX = 0.0;
  private double originY = 0.0;
  private double devX = 0.0;
  private double devXX = 0.0;
  private double devY = 0.0;
  private double devYY = 0.0;
  private double devXY = 0.0;

  private void append(Double x, Double y) {
    if (x == null || x.isNaN() || y == null || y.isNaN()) {
      return;
    }

    if (count == 0) {
      originX = x;
      originY = y;
    }
    double dx = x - originX;
    double dy = y - originY;
    devX += dx;
    devXX += dx * dx;
    devY += dy;
    devYY += dy * dy;
    devXY += dx * dy;

    count++;
    totalX += x;
    totalXX += x * x;
    totalY += y;
    totalYY += y * y;
    totalXY += x * y;
  }

  /*
   * Count of non-null pairs of values.
   */
  public long getCount() {
    return count;
  }

  /*
   * Sum of X values.
   */
  public double getTotalX() {
    return totalX;
  }

  /*
   * Sum of Y values.
   */
  public double getTotalY() {
    return totalY;
  }

  /*
   * Sum of X^2 values.
   */
  public double getTotalXX() {
    return totalXX;
  }

  /*
   * Sum of X * Y values.
   */
  public double getTotalXY() {
    return totalXY;
  }

  /*
   * Sum of Y^2 values.
   */
  public double getTotalYY() {
    return totalYY;
  }

  /** The sum of the squares of the distances of the X values from their mean. */
  double sumOfSquaresX() {
    return devXX - devX * devX / count;
  }

  /** The sum of the products of the distances of the X and Y values from their means. */
  double sumOfProducts() {
    return devXY - devX * devY / count;
  }

  /*
   * Compute the covariance of X and Y.
   */
  public double covariance() {
    if (count < 2) {
      return Double.NaN;
    }

    return sumOfProducts() / count;
  }

  /*
   * Compute the Pearson correlation between X and Y.
   */
  public double pearsonCorrelation() {
    if (count < 2) {
      return Double.NaN;
    }

    double n_stdev_x = Math.sqrt(count * devXX - devX * devX);
    double n_stdev_y = Math.sqrt(count * devYY - devY * devY);
    return (count * devXY - devX * devY) / (n_stdev_x * n_stdev_y);
  }

  /*
   * Compute the R-Squared between X and Y (which equals the Pearson correlation ^ 2).
   */
  public double rSquared() {
    double correl = this.pearsonCorrelation();
    return correl * correl;
  }

  /**
   * Create the CorrelationStats between two series
   *
   * @param x Array of X values
   * @param y Array of Y values
   * @return CorrelationStats object for the 2 series.
   */
  public static CorrelationStatistics compute(Double[] x, Double[] y) {
    if (x.length != y.length) {
      throw new IllegalArgumentException("Left and right lengths are not the same.");
    }

    CorrelationStatistics output = new CorrelationStatistics();
    for (int i = 0; i < x.length; i++) {
      output.append(x[i], y[i]);
    }
    return output;
  }

  public static CorrelationStatistics[][] computeMatrix(Double[][] data) {
    int len = data[0].length;

    Context context = Context.getCurrent();
    CorrelationStatistics[][] output = new CorrelationStatistics[data.length][];
    for (int i = 0; i < data.length; i++) {
      if (data[i].length != len) {
        throw new IllegalArgumentException("Data lengths are not consistent.");
      }
      output[i] = new CorrelationStatistics[data.length];
      for (int j = 0; j < data.length; j++) {
        if (j < i) {
          output[i][j] = output[j][i];
        } else {
          output[i][j] = compute(data[i], data[j]);
        }

        context.safepoint();
      }
    }
    return output;
  }

  public static double spearmanRankCorrelation(Double[] x, Double[] y) {
    double[][] pairedRanks = Rank.pairedRanks(x, y, Rank.Method.AVERAGE);

    Context context = Context.getCurrent();
    CorrelationStatistics computation = new CorrelationStatistics();
    for (int i = 0; i < pairedRanks[0].length; i++) {
      computation.append(pairedRanks[0][i], pairedRanks[1][i]);
      context.safepoint();
    }
    return computation.pearsonCorrelation();
  }
}
