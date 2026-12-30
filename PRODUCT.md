# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who want to track media across types and systems in one place.

## Product Purpose

Provide one place to track content instead of requiring separate accounts for movies, TV, games, literature, and other media.

## Positioning

A self-hosted, multi-media tracker intended to replace a patchwork of single-medium services such as Trakt, Backloggd, and MyAnimeList.

## Operating Context

An instance has a shared Catalog and separate personal Libraries. Users browse or add media, track their progress and status, and manage their watch queue and viewing history.

## Capabilities and Constraints

- Self-hosting, accessibility, and customizability are product requirements. The interface must be able to present information densely.
- Movies and TV are currently user-facing. Games, literature, and other media are part of the product direction, not a claim of current support.
- Users can add catalog entries manually or use optional TMDB search. Personal tracking remains private.
- Saves require an instance connection and server confirmation. Failed requests can be retried; a disconnected tab retains its last confirmed data and marks it potentially stale.
- Users can export their library to JSON.

## Brand Commitments

The product is named mml, short for My Media List. Its existing mark is `static/mark.svg`.

## Product Principles

- Unify media tracking across types rather than requiring a separate service for each.
- Keep the shared Catalog distinct from each user's personal Library.
- Support accessible, customizable workflows that can present information densely.
- Make confirmed saves and connection failures clear.
- Preserve manual entry and access to existing catalog entries when external search is unavailable.
