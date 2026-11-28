'use strict';

// All built-in bots. To add one: create bots/<name>.js exporting
// { id, name, description, decide(view) } and add it to this list.
const list = [require('./rnd25')];

const byId = new Map(list.map((b) => [b.id, b]));

module.exports = {
  list,
  get: (id) => byId.get(id),
};
