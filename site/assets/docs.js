const sidebar = document.querySelector('.guide-sidebar details');
const compact = matchMedia('(max-width: 740px)');

function syncSidebar() {
  sidebar.open = !compact.matches;
}
syncSidebar();
compact.addEventListener('change', syncSidebar);
document.querySelectorAll('.docs-outline a').forEach(link => link.addEventListener('click', () => {
  if (compact.matches) sidebar.open = false;
}));
