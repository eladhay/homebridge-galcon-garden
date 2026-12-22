# Changelog

## Source preview

This is a review build for one GL7001A on a Linux Homebridge host. The npm package remains private and `UNLICENSED`.

### Included

- A HomeKit irrigation valve with status-only setup and separately enabled timed manual watering.
- A local Bluetooth access check, guided discovery and confirmation of idle before linking.
- A full Plugin Config editor with manual limits, read-only program estimates and a time-left snapshot.
- Weekly and Cyclic draft planning, comparison tools and a browser simulator using sample data.
- Optional rain advice with hourly totals, forecast age checks and a preview of affected starts.
- A linked author badge and optional support links.

### Known limits

Apple Home can remain unavailable after a successful Bluetooth reading. A timer report cannot verify physical flow. Program estimates may be stale, and drafts cannot change the timer’s schedule. Rain decisions are advisory.

See [compatibility and evidence](docs/RELEASE.md), [setup](docs/INSTALL.md) and [safe recovery](docs/INSTALL.md#troubleshooting-and-rollback).
