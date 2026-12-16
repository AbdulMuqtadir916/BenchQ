# Autofill geography reference data

The country codes, first-level subdivisions and city names come from the [GeoNames data export](https://www.geonames.org/export/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Snapshot retrieved on 2026-12-08.

The source files are `countryInfo.txt`, `admin1CodesASCII.txt` and `cities15000.zip`. The JSON keeps country codes, subdivision codes and names, and populated place names grouped by country and subdivision. It drops coordinates and other unused metadata, deduplicates identical labels within the same subdivision, and sorts city names. The cities file covers major places and capitals. The editor also accepts custom locations.
