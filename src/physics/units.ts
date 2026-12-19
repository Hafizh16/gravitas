/**
 * Units and constants (PHYSICS §1).
 *
 * Internal units: length = AU, mass = M☉, time = yr_G (the Gaussian year: the period of a
 * massless body at 1 AU around 1 M☉). With the IAU AU and GM☉ this makes G = 4π² exact.
 */

/** IAU 2012 Resolution B2: the astronomical unit, exact, in metres. */
export const AU_M = 149_597_870_700;
/** Heliocentric gravitational constant (IAU 2015 B3 nominal / DE440), m³ s⁻². */
export const GM_SUN_SI = 1.32712440041e20;
/** CODATA 2018 Newtonian constant, m³ kg⁻¹ s⁻², used only for SI energy readouts. */
export const G_SI = 6.6743e-11;
/** Speed of light, m s⁻¹ (exact). */
export const C_SI = 299_792_458;
/** Stefan–Boltzmann constant, W m⁻² K⁻⁴ (CODATA 2018). */
export const SIGMA_SB = 5.670374419e-8;

export const SECONDS_PER_DAY = 86_400;
/** One internal time unit (yr_G) in seconds: 2π √(AU³ / GM☉) = 31 558 196.0 s. */
export const YEAR_S = 2 * Math.PI * Math.sqrt((AU_M * AU_M * AU_M) / GM_SUN_SI);
/** One internal time unit in days: 365.256 898… d. */
export const YEAR_D = YEAR_S / SECONDS_PER_DAY;

/** Gravitational constant in AU³ M☉⁻¹ yr_G⁻². */
export const G = 4 * Math.PI * Math.PI;
/** Speed of light in AU / yr_G. */
export const C_AU_YR = (C_SI * YEAR_S) / AU_M;

/** Solar mass in kg (GM☉ / G), for SI readouts only. */
export const M_SUN_KG = GM_SUN_SI / G_SI;
/** 1 AU / yr_G in km s⁻¹. */
export const KMS_PER_AU_YR = AU_M / YEAR_S / 1000;
/** One internal energy unit (M☉ AU² yr_G⁻²) in joules. */
export const ENERGY_UNIT_J = M_SUN_KG * (AU_M / YEAR_S) * (AU_M / YEAR_S);

/** IAU 2015 B3 nominal solar values. */
export const R_SUN_M = 695_700e3;
export const R_SUN_AU = R_SUN_M / AU_M;
export const L_SUN_W = 3.828e26;
export const T_SUN_K = 5772;

/** IAU 2009 System of Astronomical Constants mass ratios (Luzum et al. 2011). */
export const SUN_EARTH_MASS_RATIO = 332_946.0487;
export const EARTH_MOON_MASS_RATIO = 81.300_568;
export const SUN_JUPITER_MASS_RATIO = 1047.348_644;
export const M_EARTH = 1 / SUN_EARTH_MASS_RATIO;
export const M_MOON = M_EARTH / EARTH_MOON_MASS_RATIO;
export const M_JUPITER = 1 / SUN_JUPITER_MASS_RATIO;

/** Mean radii (IAU WGCCRE 2015, Archinal et al. 2018). */
export const R_EARTH_AU = 6371.0084e3 / AU_M;
export const R_JUPITER_AU = 69_911e3 / AU_M;
export const R_MOON_AU = 1737.4e3 / AU_M;

/** Density conversion: 1 g cm⁻³ expressed in M☉ AU⁻³. */
export const GCC_TO_INTERNAL = (1000 * AU_M * AU_M * AU_M) / M_SUN_KG;
