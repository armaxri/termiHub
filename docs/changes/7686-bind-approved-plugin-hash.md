### Security

- A native plugin without a signature or install record, such as one copied
  into the plugins folder by hand, now loads only if its library still has the
  exact bytes you approved. Before, its library could be replaced between the
  trust check and the load (#7686).
