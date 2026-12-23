export default {
  async fetch(request, env) {
    return env.EDGE.fetch(request);
  },
};
