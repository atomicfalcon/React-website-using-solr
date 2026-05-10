# Apache Solr Web Integration

Maier Ali 

## Overview
A full-stack web search interface integrated with Apache Solr,
built with React (frontend) and Node.js/Express (backend proxy).

## Features
- Real-time search with debounce
- Autocomplete suggestions
- Term highlighting
- Pagination
- Responsive UI

## Setup
1. Start Apache Solr: `solr start`
2. Start proxy: `node server.js`
3. Start React: `cd solr-frontend && npm start`

## Tech Stack
- Apache Solr 9.10.1
- Node.js + Express
- React 18