(function(window){
  'use strict';

  const auth = window.KSurplusAuth;
  if (!auth) return;

  function redirectToLogin(){
    window.location.replace('login.html');
  }

  function ensureSession(){
    try {
      return auth.requireAdmin(['superAdmin','admin','manager','regularUser']);
    } catch(e) {
      redirectToLogin();
      return null;
    }
  }

  const session = ensureSession();
  if (!session) return;
  window.AdminContext = session;

  function updateUserBadge(){
    if (!session || !session.user) return;
    var nameEl = document.getElementById('current-user-name');
    var roleEl = document.getElementById('current-user-role');
    if (nameEl) nameEl.textContent = session.user.name;
    if (roleEl) {
      var roleDef = auth.ROLE_DEFINITIONS[session.user.role];
      roleEl.textContent = roleDef ? roleDef.label : session.user.role;
    }
  }

  function showSection(hash){
    var target = (hash || '#inventory').replace('#','');
    var sections = document.querySelectorAll('.section');
    var navLinks = document.querySelectorAll('.sidebar nav a');
    sections.forEach(function(section){
      section.classList.toggle('active', section.id === target);
    });
    navLinks.forEach(function(link){
      var href = link.getAttribute('href') || '';
      link.classList.toggle('active', href.replace('#','') === target);
    });
  }

  function bindNavigation(){
    var navLinks = document.querySelectorAll('.sidebar nav a');
    navLinks.forEach(function(link){
      var href = link.getAttribute('href') || '';
      if (!href.startsWith('#')) return;
      link.addEventListener('click', function(e){
        e.preventDefault();
        if (location.hash !== href) {
          history.pushState(null, '', href);
        }
        showSection(href);
      });
    });
    window.addEventListener('hashchange', function(){
      showSection(location.hash);
    });
    showSection(location.hash);
  }

  function bindLogout(){
    var buttons = document.querySelectorAll('[data-action="logout"], #sidebar-logout-btn');
    buttons.forEach(function(btn){
      btn.addEventListener('click', function(e){
        e.preventDefault();
        if (confirm('Are you sure you want to logout?')) {
          auth.logout('Manual logout');
          redirectToLogin();
        }
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function(){
    updateUserBadge();
    bindNavigation();
    bindLogout();
  });

  window.AdminShell = {
    getSession: function(){ return session; },
    getPermissions: function(){ return session.permissions || {}; }
  };
})(window);
